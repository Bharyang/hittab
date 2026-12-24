import { createUniqueId, type ComponentProps } from "solid-js"

export function Wordmark(
  props: Pick<ComponentProps<"svg">, "class"> & { fade?: boolean; muted?: boolean; outline?: boolean },
) {
  const mask = createUniqueId()
  const maskGradient = createUniqueId()

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 535.3846 129"
      fill="none"
      classList={{
        [props.class ?? ""]: !!props.class,
        "overflow-visible [&_path]:[vector-effect:non-scaling-stroke]": props.outline,
      }}
    >
      <g opacity={props.muted === false ? 1 : 0.6} class="[[data-color-scheme=dark]_&]:opacity-100">
        <g mask={props.fade === false ? undefined : `url(#${mask})`}>
          <g
            opacity={props.muted === false ? 1 : 0.16 * 0.7}
            fill={props.outline ? "none" : "currentColor"}
            stroke={props.outline ? "currentColor" : undefined}
            stroke-width={props.outline ? 1 : undefined}
          >
            <path
              pathLength={props.outline ? 1 : undefined}
              d="M0 0H18.4615V18.4615H73.8462V110.7692H55.3846V36.9231H18.4615V110.7692H0V0Z"
            />
            <path
              pathLength={props.outline ? 1 : undefined}
              d="M120 0H138.4615V9.2308H120V0ZM92.3077 18.4615H138.4615V92.3077H166.1538V110.7692H92.3077V92.3077H120V36.9231H92.3077V18.4615Z"
            />
            <path
              pathLength={props.outline ? 1 : undefined}
              d="M203.0769 0H221.5385V18.4615H258.4615V36.9231H221.5385V92.3077H258.4615V110.7692H203.0769V36.9231H184.6154V18.4615H203.0769V0Z"
            />
            <path
              pathLength={props.outline ? 1 : undefined}
              d="M295.3846 0H313.8462V18.4615H350.7692V36.9231H313.8462V92.3077H350.7692V110.7692H295.3846V36.9231H276.9231V18.4615H295.3846V0Z"
            />
            <path
              pathLength={props.outline ? 1 : undefined}
              d="M369.2308 18.4615H443.0769V110.7692H369.2308V55.3846H424.6154V36.9231H369.2308V18.4615ZM387.6923 73.8462V92.3077H424.6154V73.8462H387.6923Z"
            />
            <path
              pathLength={props.outline ? 1 : undefined}
              d="M461.5385 0H480V18.4615H535.3846V110.7692H461.5385V0ZM480 36.9231V92.3077H516.9231V36.9231H480Z"
            />
          </g>
        </g>
      </g>
      <defs>
        <mask id={mask} style="mask-type:alpha" maskUnits="userSpaceOnUse" x="0" y="0" width="535.3846" height="129">
          <rect width="535.3846" height="129" fill={`url(#${maskGradient})`} />
        </mask>
        <linearGradient id={maskGradient} x1="267.6923" y1="68" x2="267.6923" y2="129" gradientUnits="userSpaceOnUse">
          <stop stop-color="white" stop-opacity="0.7" />
          <stop offset="1" stop-color="white" stop-opacity="0" />
        </linearGradient>
      </defs>
    </svg>
  )
}
