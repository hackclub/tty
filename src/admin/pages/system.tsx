import { ServerCogIcon } from "lucide-react"
import { Empty, PageHeader, Panel } from "@/admin/components/common"

export function SystemPage() {
  return (
    <>
      <PageHeader title="System" description="Which settings this server has, by feature." />
      <Panel>
        <Empty title="In progress" icon={ServerCogIcon}>
          This page isn't finished yet. Run npm run doctor in the project for the same check.
        </Empty>
      </Panel>
    </>
  )
}
