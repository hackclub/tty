import * as React from "react"
import { Toaster as Sonner, type ToasterProps } from "sonner"

const Toaster = ({ ...props }: ToasterProps) => {
  return (
    <Sonner
      theme="dark"
      className="toaster group"
      icons={{
        success: <span className="size-[7px] rounded-full bg-ok" />,
        info: <span className="size-[7px] rounded-full bg-muted-foreground" />,
        warning: <span className="size-[7px] rounded-full bg-warn" />,
        error: <span className="size-[7px] rounded-full bg-bad" />,
        loading: <span className="size-[7px] animate-pulse rounded-full bg-muted-foreground" />,
      }}
      style={
        {
          "--normal-bg": "#232326",
          "--normal-text": "var(--foreground)",
          "--normal-border": "var(--edge)",
          "--border-radius": "14px",
          "--width": "min(560px, calc(100vw - 32px))",
          fontFamily: "var(--font-sans)",
        } as React.CSSProperties
      }
      toastOptions={{
        classNames: {
          toast: "!shadow-[0_18px_48px_rgba(0,0,0,.55)] !text-[14.5px]", icon: "!mt-[7px] !h-auto !w-auto !self-start",
        },
      }}
      {...props}
    />
  )
}

export { Toaster }
