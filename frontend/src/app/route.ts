export const routes = {
  overview: { hash: "#overview", title: "Overview" },
  budgets: { hash: "#budgets", title: "Budgets" },
  recurring: { hash: "#recurring", title: "Recurring payments" },
  backup: { hash: "#backup", title: "Backup and restore" },
  paypalReconciliation: { hash: "#paypal-reconciliation", title: "PayPal reconciliation" },
  inbox: { hash: "#inbox", title: "Inbox" },
  review: { hash: "#review", title: "Review" },
  transactions: { hash: "#transactions", title: "Transactions" },
  imports: { hash: "#imports", title: "Imports" },
  rules: { hash: "#rules", title: "Rules" },
  merchantReview: {
    hash: "#merchant-review",
    title: "Merchant identity evaluation",
  },
} as const

export type RouteKey = keyof typeof routes

const aliases: Readonly<Record<string, RouteKey>> = {
  "#categorization": "review",
  "#categorizationreview": "review",
  "#review": "review",
  "#inbox": "inbox",
  "#transaction-review": "transactions",
  "#transaction-reviewtransactions": "transactions",
  "#transactions": "transactions",
  "#merchant-review": "merchantReview",
  "#advanced": "merchantReview",
  "#overview": "overview",
  "#budgets": "budgets",
  "#recurring": "recurring",
  "#backup": "backup",
  "#paypal-reconciliation": "paypalReconciliation",
  "#imports": "imports",
  "#rules": "rules",
}

export function routeFromHash(hash: string): RouteKey {
  return aliases[hash.split("?")[0].toLowerCase()] ?? "overview"
}
