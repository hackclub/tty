import * as React from "react"
import { initials } from "@/admin/lib/format"

export function SlackAvatar({ slackId, name, className = "size-9 text-sm" }: { slackId: string; name: string | null; className?: string }) {
  const [failed, setFailed] = React.useState(false)
  React.useEffect(() => setFailed(false), [slackId])
  return (
    <span className={`grid flex-none place-items-center overflow-hidden rounded-full bg-gradient-to-br from-[#3b3e45] to-[#26272b] font-semibold ${className}`}>
      {failed ? (
        initials(name)
      ) : (
        <img src={`/api/admin/avatar?slackId=${encodeURIComponent(slackId)}`} alt="" loading="lazy" decoding="async" className="size-full object-cover" onError={() => setFailed(true)} />
      )}
    </span>
  )
}
