{
  lib,
  stdenvNoCC,
  stdenv,
  callPackage,
  bun,
  nodejs,
  sysctl,
  makeBinaryWrapper,
  models-dev,
  ripgrep,
  wayland,
  installShellFiles,
  versionCheckHook,
  writableTmpDirAsHomeHook,
  node_modules ? callPackage ./node_modules.nix { },
}:
stdenvNoCC.mkDerivation (finalAttrs: {
  pname = "hittab";
  inherit (node_modules) version src;
  inherit node_modules;

  nativeBuildInputs = [
    bun
    nodejs # for patchShebangs node_modules
    installShellFiles
    makeBinaryWrapper
    models-dev
    writableTmpDirAsHomeHook
  ];

  postPatch = ''
    # NOTE: Relax Bun version check to be a warning instead of an error
    substituteInPlace packages/script/src/index.ts \
      --replace-fail 'throw new Error(`This script requires bun@''${expectedBunVersionRange}' \
                     'console.warn(`Warning: This script requires bun@''${expectedBunVersionRange}'
  '';

  configurePhase = ''
    runHook preConfigure

    cp -R ${finalAttrs.node_modules}/. .
    patchShebangs node_modules
    patchShebangs packages/*/node_modules

    runHook postConfigure
  '';

  env.MODELS_DEV_API_JSON = "${models-dev}/dist/_api.json";
  env.HITTAB_DISABLE_MODELS_FETCH = true;
  env.HITTAB_VERSION = finalAttrs.version;
  env.HITTAB_CHANNEL = "prod";
  env.NODE_OPTIONS = "--max-old-space-size=4096";

  buildPhase = ''
    runHook preBuild

    cd ./packages/cli
    # Headless CLI build until a dedicated Nix derivation builds packages/desktop/apps/web.
    bun --bun ./script/build.ts --single --skip-install --skip-ripgrep --skip-web-ui

    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall

    install -Dm755 dist/cli-*/bin/hittab $out/bin/hittab

    # OpenTUI dlopens Wayland for clipboard images.
    wrapProgram $out/bin/hittab \
      --prefix PATH : ${
        lib.makeBinPath (
          [
            ripgrep
          ]
          # bun runs sysctl to detect if running on rosetta2
          ++ lib.optional stdenvNoCC.hostPlatform.isDarwin sysctl
        )
      } ${lib.optionalString stdenvNoCC.hostPlatform.isLinux ''
        --prefix LD_LIBRARY_PATH : ${lib.makeLibraryPath [ wayland stdenv.cc.cc ]}
      ''}

    ln -s hittab $out/bin/hittab2

    runHook postInstall
  '';

  postInstall = lib.optionalString (stdenvNoCC.buildPlatform.canExecute stdenvNoCC.hostPlatform) ''
    # v2 dropped the `completion` subcommand; --completions is the global flag.
    # --completions also accepts sh, which emits the same script as bash.
    # staged to files, substitute below rejects anything that is not a regular file
    $out/bin/hittab --completions bash > hittab.bash
    $out/bin/hittab --completions zsh > _hittab
    $out/bin/hittab --completions fish > hittab.fish

    installShellCompletion --cmd hittab \
      --bash hittab.bash \
      --fish hittab.fish \
      --zsh _hittab

    # HITTAB_CLI_NAME is a build-time define, so the hittab2 copies are
    # renamed rather than regenerated. --replace-fail is a global literal
    # substitution, so any lowercase hittab that later appears in a
    # description or help text ships as hittab2 in the hittab2 copy.
    substitute hittab.bash hittab2.bash --replace-fail hittab hittab2
    substitute _hittab _hittab2 --replace-fail hittab hittab2
    substitute hittab.fish hittab2.fish --replace-fail hittab hittab2

    installShellCompletion --cmd hittab2 \
      --bash hittab2.bash \
      --fish hittab2.fish \
      --zsh _hittab2
  '';

  nativeInstallCheckInputs = [
    versionCheckHook
    writableTmpDirAsHomeHook
  ];
  doInstallCheck = true;
  versionCheckKeepEnvironment = [ "HOME" "HITTAB_DISABLE_MODELS_FETCH" ];
  versionCheckProgramArg = "--version";

  passthru = {
    env = finalAttrs.env;
  };

  meta = {
    description = "The open source coding agent";
    homepage = "https://hittab.com";
    license = lib.licenses.mit;
    mainProgram = "hittab";
    inherit (node_modules.meta) platforms;
  };
})
