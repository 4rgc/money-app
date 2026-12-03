import { Field, FieldLabel } from "@/components/ui/field"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"

export function RuleSelect({ label, value, options, disabled, onChange }: {
  label: string
  value: string
  options: { value: string; label: string }[]
  disabled?: boolean
  onChange: (value: string) => void
}) {
  const id = `rules-${label.toLowerCase().replaceAll(" ", "-")}`
  return (
    <Field className="min-w-0 max-w-sm">
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Select value={value} items={options} disabled={disabled} onValueChange={value => {
        if (value !== null) onChange(value)
      }}>
        <SelectTrigger id={id} aria-label={label} className="w-full min-w-0">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map(option => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
        </SelectContent>
      </Select>
    </Field>
  )
}
