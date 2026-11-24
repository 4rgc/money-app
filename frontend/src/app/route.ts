export const routes = {
  overview: { hash: "#overview", title: "Overview" },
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
  "#transaction-review": "transactions",
  "#transaction-reviewtransactions": "transactions",
  "#transactions": "transactions",
  "#merchant-review": "merchantReview",
  "#advanced": "merchantReview",
  "#overview": "overview",
  "#imports": "imports",
  "#rules": "rules",
}

export function routeFromHash(hash: string): RouteKey {
  return aliases[hash.toLowerCase()] ?? "overview"
}
