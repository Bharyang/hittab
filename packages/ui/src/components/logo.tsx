import { type ComponentProps } from "solid-js"

export const Mark = (props: { class?: string }) => {
  return (
    <svg
      data-component="logo-mark"
      classList={{ [props.class ?? ""]: !!props.class }}
      viewBox="0 0 16 20"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <path data-slot="logo-logo-mark-shadow" d="M5 8H11V12H5V8Z" fill="var(--icon-weak-base)" />
      <path data-slot="logo-logo-mark-h" d="M0 0H5V20H0V0ZM11 0H16V20H11V0Z" fill="var(--icon-strong-base)" />
    </svg>
  )
}

export const Splash = (props: Pick<ComponentProps<"svg">, "ref" | "class">) => {
  return (
    <svg
      ref={props.ref}
      data-component="logo-splash"
      classList={{ [props.class ?? ""]: !!props.class }}
      viewBox="0 0 80 100"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <path d="M25 40H55V60H25V40Z" fill="var(--icon-base)" />
      <path d="M0 0H25V100H0V0ZM55 0H80V100H55V0Z" fill="var(--icon-strong-base)" />
    </svg>
  )
}

export const Logo = (props: { class?: string }) => {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 174 42"
      fill="none"
      classList={{ [props.class ?? ""]: !!props.class }}
    >
      <g>
        <path d="M6 18H18V36H6V18Z" fill="var(--icon-weak-base)" />
        <path d="M0 0H6V6H24V36H18V12H6V36H0V0Z" fill="var(--icon-base)" />
        <path d="M39 0H45V3H39V0ZM30 6H45V30H54V36H30V30H39V12H30V6Z" fill="var(--icon-base)" />
        <path d="M72 18H84V30H72V18Z" fill="var(--icon-weak-base)" />
        <path d="M66 0H72V6H84V12H72V30H84V36H66V12H60V6H66V0Z" fill="var(--icon-base)" />
        <path d="M102 18H114V30H102V18Z" fill="var(--icon-weak-base)" />
        <path d="M96 0H102V6H114V12H102V30H114V36H96V12H90V6H96V0Z" fill="var(--icon-strong-base)" />
        <path d="M126 24H138V30H126V24Z" fill="var(--icon-weak-base)" />
        <path d="M120 6H144V36H120V18H138V12H120V6ZM126 24V30H138V24H126Z" fill="var(--icon-strong-base)" />
        <path d="M156 18H168V30H156V18Z" fill="var(--icon-weak-base)" />
        <path d="M150 0H156V6H174V36H150V0ZM156 12V30H168V12H156Z" fill="var(--icon-strong-base)" />
      </g>
    </svg>
  )
}
