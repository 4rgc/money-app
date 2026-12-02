import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { useImportsSession } from "./session"
import { useLayoutEffect, useRef } from "react"
import { useControlFocus } from "./use-control-focus"

export function AccountSetup({ locked }: { locked: boolean }) {
  const { store, state } = useImportsSession()
  const account = useRef<HTMLSelectElement>(null)
  const name = useRef<HTMLInputElement>(null)
  const focusReturn = useControlFocus()
  const availableAccounts = state.accounts.filter(item => item.account_type === (state.setup.adapter === "paypal" ? "paypal" : "regular"))
  useLayoutEffect(() => {
    const active = document.activeElement === document.body ? null : document.activeElement
    const destination = focusReturn.current.take(active, origin => origin instanceof HTMLElement && origin.isConnected)
    const target = destination === "name" ? name.current : destination === "account" ? account.current : null
    if (target && !target.disabled && document.hasFocus()) target.focus()
  })
  const beginFocusReturn = (origin: HTMLElement, destination: "account" | "name") => {
    if (document.activeElement === origin) focusReturn.current.begin(origin, destination)
  }
  return <div className="min-w-0 space-y-3">
    <div className="space-y-2">
      <Label htmlFor="import-account">Account</Label>
      <select ref={account} id="import-account" className="min-h-11 w-full rounded border border-foreground/60 bg-background p-2 text-sm outline-foreground hover:bg-muted active:translate-y-px focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-foreground focus-visible:outline-offset-2 focus-visible:ring-0"
        disabled={locked} value={state.setup.accountId ?? ""}
        onChange={event => store.setAccount(event.target.value ? Number(event.target.value) : null)}>
        <option value="">Select an account</option>
         {availableAccounts.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}
      </select>
    </div>
    {state.accountList === "loading" && <p role="status">Loading accounts…</p>}
      {state.accountList === "ready" && !availableAccounts.length && <p>
        {state.setup.adapter === "paypal"
          ? "No PayPal accounts yet. Create one for this import format."
          : "No accounts yet. Create an account to use for imports."}
      </p>}
    {state.accountList === "error" && <div className="space-y-2">
      <p role="alert">Accounts could not be loaded. Your file and mapping are unchanged.</p>
      <Button variant="outline" className="min-h-11 whitespace-normal border-foreground/60 dark:border-foreground/60 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-foreground focus-visible:outline-offset-2 focus-visible:ring-0" onClick={() => void store.loadAccounts()}>Retry loading accounts</Button>
    </div>}
    {!state.newAccount && <Button variant="outline" className="min-h-11 whitespace-normal border-foreground/60 dark:border-foreground/60 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-foreground focus-visible:outline-offset-2 focus-visible:ring-0" disabled={locked}
      onClick={event => { beginFocusReturn(event.currentTarget, "name"); store.showNewAccount() }}>Create new account</Button>}
    {state.newAccount && <div className="space-y-2">
      <Label htmlFor="new-account-name">New account name</Label>
      <Input ref={name} id="new-account-name" className="min-h-11 border-foreground/60 dark:border-foreground/60 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-foreground focus-visible:outline-offset-2 focus-visible:ring-0" maxLength={100} disabled={locked || !!state.creation}
        value={state.accountName} onChange={event => store.setAccountName(event.target.value)} />
      <p className="text-sm text-muted-foreground">{state.setup.adapter === "paypal"
        ? "This creates a dedicated PayPal account and saves it immediately, even if you leave without importing."
        : "Creating an account saves it immediately, even if you leave without importing."}</p>
      <Button variant="outline" className="min-h-11 whitespace-normal border-foreground/60 dark:border-foreground/60 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-foreground focus-visible:outline-offset-2 focus-visible:ring-0" disabled={locked || !!state.creation}
          onClick={event => { beginFocusReturn(event.currentTarget, "account"); void store.createAccount() }}>
        {state.setup.adapter === "paypal" ? "Create PayPal account" : "Create account"}
      </Button>
    </div>}
     {state.existingAccount && state.existingAccount.account_type === (state.setup.adapter === "paypal" ? "paypal" : "regular") &&
       <Button variant="outline" className="min-h-11 whitespace-normal border-foreground/60 dark:border-foreground/60 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-foreground focus-visible:outline-offset-2 focus-visible:ring-0" disabled={locked}
         onClick={event => { beginFocusReturn(event.currentTarget, "account"); store.selectExistingAccount() }}>Select existing account</Button>}
  </div>
}
