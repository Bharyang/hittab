//! Ollama on this computer: whether it answers and has a model, and getting it that far. The server
//! lists its models by itself once it answers (`packages/core/src/plugin/provider/ollama.ts`).

use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::Duration;

use hittab_i18n::t;
use rune::Tx;
use serde_json::{Value, json};

use super::{Local, SETUP};
use crate::App;
use crate::jobs::Apply;

const ADDRESS: &str = "http://127.0.0.1:11434";
const DOWNLOAD_PAGE: &str = "https://ollama.com/download";
/// How many tokens the model works with. On most computers Ollama gives 4096, which is less than the
/// AI's instructions and tools take, so it would forget what it was asked.
const ROOM: u32 = 16_384;
const LOOK_EVERY: Duration = Duration::from_secs(2);
/// How long Ollama may take to answer once started, and how long its own installer is waited for.
const START_LOOKS: usize = 45;
const BY_HAND_LOOKS: usize = 30 * 30;

fn agent(patience: Option<Duration>) -> ureq::Agent {
    net_trust::build_agent(
        net_trust::agent_config_for(ADDRESS)
            .timeout_connect(Some(Duration::from_secs(2)))
            .timeout_global(patience)
            .http_status_as_error(false)
            .proxy(None)
            .build(),
    )
}

/// The models Ollama has here, or `None` when it doesn't answer.
fn models(agent: &ureq::Agent) -> Option<Vec<String>> {
    let text = agent.get(format!("{ADDRESS}/api/tags")).call().ok()?.body_mut().read_to_string().ok()?;
    let answer: Value = serde_json::from_str(&text).ok()?;
    Some(answer["models"].as_array()?.iter().filter_map(|m| m["name"].as_str().map(str::to_owned)).collect())
}

fn state(models: Option<Vec<String>>) -> Local {
    match models.and_then(|all| all.into_iter().next()) {
        Some(model) => Local::Ready { model },
        None => Local::Off,
    }
}

/// Says where things stand from the worker thread.
fn teller(s: &App) -> impl Fn(Local) + Send + 'static {
    let deliver = s.deliverer();
    move |local| {
        deliver(Box::new(move |s: &mut App, tx: &mut Tx| {
            tx.instant();
            s.kernel.slots.get_mut(&SETUP).local = local;
        }) as Apply);
    }
}

pub(super) fn look(s: &mut App) {
    let tell = teller(s);
    std::thread::Builder::new()
        .name("hittab-ollama-look".into())
        .spawn(move || tell(state(models(&agent(Some(Duration::from_secs(5)))))))
        .ok();
}

pub(super) fn set_up(s: &mut App, model: &'static str) {
    let setup = s.kernel.slots.get_mut(&SETUP);
    if setup.local.busy() {
        return;
    }
    setup.local = Local::Starting;
    let tell = teller(s);
    let deliver = s.deliverer();
    std::thread::Builder::new()
        .name("hittab-ollama-setup".into())
        .spawn(move || {
            let open_page = || {
                deliver(Box::new(|_: &mut App, tx: &mut Tx| {
                    crate::open_in::open_external(tx, DOWNLOAD_PAGE);
                }) as Apply);
            };
            tell(run(model, &tell, open_page).unwrap_or_else(Local::Failed));
        })
        .ok();
}

fn run(model: &str, tell: &impl Fn(Local), open_page: impl Fn()) -> Result<Local, String> {
    let quick = agent(Some(Duration::from_secs(5)));
    let answers = |looks: usize| {
        (0..looks).any(|at| {
            if at > 0 {
                std::thread::sleep(LOOK_EVERY);
            }
            models(&quick).is_some()
        })
    };
    if !answers(1) {
        if program().is_none() {
            tell(Local::Installing);
            if !install() {
                tell(Local::ByHand);
                open_page();
                if !(0..BY_HAND_LOOKS).any(|_| {
                    std::thread::sleep(LOOK_EVERY);
                    program().is_some() || models(&quick).is_some()
                }) {
                    return Ok(Local::Off);
                }
            }
        }
        tell(Local::Starting);
        // An installer starts it by itself, so it gets a moment before it is started here.
        if !answers(5) {
            start();
            if !answers(START_LOOKS) {
                return Err(t!("rune.setup.local.noAnswer").to_owned());
            }
        }
    }
    if let Local::Ready { model: here } = state(models(&quick)) {
        // The person's own models stay as they are.
        if here == model {
            make_room(model)?;
        }
        return Ok(Local::Ready { model: here });
    }
    download(model, tell)?;
    make_room(model)?;
    Ok(Local::Ready { model: model.to_owned() })
}

/// Where Ollama is installed, when it is.
fn program() -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    let places = [std::env::var_os("LOCALAPPDATA").map(|dir| PathBuf::from(dir).join("Programs/Ollama/ollama app.exe"))];
    #[cfg(target_os = "macos")]
    let places = [Some(PathBuf::from("/Applications/Ollama.app"))];
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let places = [Some(PathBuf::from("/usr/local/bin/ollama")), Some(PathBuf::from("/usr/bin/ollama"))];
    places.into_iter().flatten().find(|path| path.exists())
}

/// Runs `command` out of sight, and says whether it worked.
fn runs(command: &mut Command) -> bool {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status().is_ok_and(|status| status.success())
}

/// A new folder only this person can write to, gone when dropped.
struct Folder(PathBuf);

impl Folder {
    fn new() -> Option<Self> {
        let path = std::env::temp_dir().join(format!("hittab-{}", hittab_kit::client::browser_rpc::uuid_v4()));
        #[cfg_attr(not(unix), allow(unused_mut))]
        let mut folder = std::fs::DirBuilder::new();
        #[cfg(unix)]
        std::os::unix::fs::DirBuilderExt::mode(&mut folder, 0o700);
        folder.create(&path).ok()?;
        Some(Self(path))
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        std::fs::remove_dir_all(&self.0).ok();
    }
}

/// Downloads `address` with the curl that every supported system brings.
fn fetch(address: &str, to: &std::path::Path) -> bool {
    runs(Command::new("curl").args(["--fail", "--silent", "--location", "--proto", "=https", "--retry", "3", "--output"]).arg(to).arg(address))
}

/// Installs Ollama with Windows' own package manager, or else with Ollama's own installer. Both
/// ways the file is only run when it is Ollama's. Where neither works, the person installs it.
#[cfg(target_os = "windows")]
fn install() -> bool {
    let winget = runs(
        Command::new("winget")
            .args(["install", "--id", "Ollama.Ollama", "--exact", "--source", "winget", "--silent"])
            .args(["--accept-source-agreements", "--accept-package-agreements", "--disable-interactivity"]),
    );
    if winget || program().is_some() {
        return true;
    }
    let Some(dir) = Folder::new() else { return false };
    let setup = dir.0.join("OllamaSetup.exe");
    fetch("https://ollama.com/download/OllamaSetup.exe", &setup)
        && runs(
            Command::new("powershell")
                .args(["-NoProfile", "-NonInteractive", "-Command"])
                .arg("$s = Get-AuthenticodeSignature -LiteralPath $env:HITTAB_CHECK; if ($s.Status -ne 'Valid' -or $s.SignerCertificate.Subject -notmatch 'O=\"?Ollama') { exit 1 }")
                .env("HITTAB_CHECK", &setup),
        )
        && runs(Command::new(&setup).args(["/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART"]))
        && program().is_some()
}

/// Puts Ollama's app into Applications, once macOS confirms that Apple checked it.
#[cfg(target_os = "macos")]
fn install() -> bool {
    let Some(dir) = Folder::new() else { return false };
    let (zip, app) = (dir.0.join("ollama.zip"), dir.0.join("Ollama.app"));
    fetch("https://ollama.com/download/Ollama-darwin.zip", &zip)
        && runs(Command::new("/usr/bin/ditto").args(["-x", "-k"]).arg(&zip).arg(&dir.0))
        && runs(Command::new("/usr/sbin/spctl").args(["--assess", "--type", "execute"]).arg(&app))
        && runs(Command::new("/usr/bin/ditto").arg(&app).arg("/Applications/Ollama.app"))
}

/// Runs Ollama's own install script, after the system asks for the person's password.
#[cfg(not(any(target_os = "windows", target_os = "macos")))]
fn install() -> bool {
    let Some(dir) = Folder::new() else { return false };
    let script = dir.0.join("install.sh");
    fetch("https://ollama.com/install.sh", &script) && runs(Command::new("pkexec").arg("/bin/sh").arg(&script)) && program().is_some()
}

fn start() {
    let Some(program) = program() else { return };
    #[cfg(target_os = "macos")]
    let mut command = {
        let mut open = Command::new("open");
        open.arg("-a").arg(program);
        open
    };
    #[cfg(target_os = "windows")]
    let mut command = Command::new(program);
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let mut command = {
        let mut serve = Command::new(program);
        serve.arg("serve");
        serve
    };
    command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().ok();
}

/// Saves [`ROOM`] with `model`, under the same name. Ollama keeps using the file it has.
fn make_room(model: &str) -> Result<(), String> {
    let body = json!({ "model": model, "from": model, "parameters": { "num_ctx": ROOM }, "stream": false });
    let mut answer = agent(Some(Duration::from_secs(120)))
        .post(format!("{ADDRESS}/api/create"))
        .header("content-type", "application/json")
        .send(body.to_string())
        .map_err(|e| e.to_string())?;
    if answer.status().is_success() {
        return Ok(());
    }
    Err(answer.body_mut().read_to_string().unwrap_or_default())
}

/// Downloads `model`, telling each further percent. Ollama carries on where a lost one stopped.
fn download(model: &str, tell: &impl Fn(Local)) -> Result<(), String> {
    tell(Local::Downloading { done: 0, total: 0 });
    let mut answer = agent(None)
        .post(format!("{ADDRESS}/api/pull"))
        .header("content-type", "application/json")
        .send(json!({ "model": model }).to_string())
        .map_err(|e| e.to_string())?;
    let mut shown = 0;
    for line in BufReader::new(answer.body_mut().as_reader()).lines() {
        let line = line.map_err(|e| e.to_string())?;
        let Ok(news) = serde_json::from_str::<Value>(&line) else { continue };
        if let Some(why) = news["error"].as_str() {
            return Err(why.to_owned());
        }
        if news["status"] == "success" {
            return Ok(());
        }
        let (Some(total), Some(done)) = (news["total"].as_u64(), news["completed"].as_u64()) else { continue };
        // The model is one big file among a few tiny ones.
        let percent = done * 100 / total.max(1);
        if total > 100_000_000 && percent > shown {
            shown = percent;
            tell(Local::Downloading { done, total });
        }
    }
    Err(t!("rune.setup.local.cutOff").to_owned())
}
