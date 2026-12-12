# Glossary

- **Transaction:** an imported bank/account record, retained even when excluded from spending.
- **Expense:** money spent on goods or services; excludes transfers, trades and savings contributions.
- **Regular spending:** everyday or recurring expenses, excluding irregular expenses such as trips.
- **Irregular spending:** exceptional expenses kept separate from regular category analysis.
- **Category:** what an expense was for, independent of regular/irregular status.
- **Group:** optional label linking irregular expenses, such as Japan trip.
- **Actual view:** expenses attributed to payment dates, with linked reimbursements attributed to original expenses.
- **Prorated view:** expenses distributed over the agreed period without adding them again as actual charges.
- **Exception:** a transaction requiring review because classification or import evidence is insufficient or conflicting.
- **Contribution:** money newly allocated to a savings account; not an investment trade or consumption expense.
- **Coverage:** the dates an import vouches for in one account: every transaction in that account between those dates is in the import, including days with no activity.
- **Complete month:** a month that every open account covers in full, with no question open that would change its totals and no PayPal purchase waiting for a file.
- **Closed account:** an account the owner no longer imports from a stated date; after that date it counts toward no month's completeness.
- **Pending charge:** a charge the account shows but has not yet posted; not money spent, and not imported.
- **Typed row:** a transaction whose type the owner or a rule set, such as transfer, contribution or income. Its type settles it; pairing never changes it.
- **Untyped row:** a transaction nobody has typed. It counts by its sign until it pairs or the owner answers for it.
- **Unreadable PayPal group:** PayPal activity the app cannot interpret, such as an authorization with nothing behind it. Ties and missing CAD values are not unreadable.
- **Waiting:** the state of a PayPal purchase, refund or PayPal-mentioning statement row while a file that could settle it is not imported yet.
- **No charge found:** the state of a PayPal purchase whose possible paying accounts are all covered and none holds its charge; it counts at PayPal's CAD amount.
- **Settled:** a PayPal purchase linked to its charge, or paid from the PayPal balance, with nothing left to ask.
- **Near charge:** a PayPal-mentioning charge close to, but not exactly, a purchase's expected amount; it is offered, never linked on its own.
- **Card-converted purchase:** a foreign-currency PayPal purchase that the card, not PayPal, converts to CAD.
- **FX rule:** a card's conversion rule the owner entered; never learned from answers.
- **About estimate:** the amount a card-converted purchase counts at until its charge links, marked "about".
- **Converted amount:** the CAD value of a row in an account kept in a foreign currency, at that day's Bank of Canada rate.
- **Handled for you:** the inbox list of links and pairs the app made without asking, each of which the owner can undo.
- **Details:** a statement row's secondary text, such as the payment processor or payee, kept alongside its description.
- **Transfer:** money moved between the owner's own accounts, including ones the owner does not import; never spending.
- **Inbox:** the one place that lists everything needing the owner's answer, each question carrying what is needed to answer it.
- **Known transfer pattern:** a description that has paired as a transfer before, or that the owner marked as sometimes a transfer.
- **Reimbursement:** money someone pays the owner back for earlier expenses; it lowers those expenses' cost instead of counting as income.

## PayPal terminology

**PayPal purchase**:
The merchant purchase recorded by PayPal: what was bought, distinct from the bank movements used to pay for it.

**PayPal purchase outgoing bank charge**:
The bank or card statement's record of money charged to the account to pay for a PayPal purchase.
_Avoid_: Matched bank/card charge, bank-side PayPal charge.

**PayPal purchase incoming bank funds**:
PayPal's record of money received from the bank or card account to pay for a PayPal purchase. This and the outgoing bank charge describe opposite sides of the same movement, not additional purchases.
_Avoid_: PayPal funding row, funding event.
