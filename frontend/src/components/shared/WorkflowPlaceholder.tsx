import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@/components/ui/alert"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"

type WorkflowPlaceholderProps = {
  title: string
  description: string
}

export function WorkflowPlaceholder({
  title,
  description,
}: WorkflowPlaceholderProps) {
  return (
    <section aria-labelledby="workflow-title" className="mx-auto w-full max-w-5xl">
      <Card>
        <CardHeader>
          <CardTitle id="workflow-title">{title}</CardTitle>
          <CardDescription>{description}</CardDescription>
        </CardHeader>
        <CardContent>
          <Alert>
            <AlertTitle>Workflow not connected yet</AlertTitle>
            <AlertDescription>
              This screen is a navigation and layout foundation only. It has no
              financial records, backend connection, or save actions.
            </AlertDescription>
          </Alert>
        </CardContent>
      </Card>
    </section>
  )
}
