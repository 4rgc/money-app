## ADDED Requirements

### Requirement: List everything that needs an answer in one inbox
The system SHALL provide one Inbox listing every question needing the owner's answer. Each question SHALL carry what is needed to answer it in place: account, date, amount, description, details and case evidence. Questions SHALL be derived from current evidence on every import and after every answer. Refused files stay on Imports, as Imports specifies.

#### Scenario: Answer from the card alone
- **WHEN** the inbox shows a question about an unexplained deposit
- **THEN** the card states the account, date, amount, description, details and the evidence for the question, for example "no matching deposit in your other accounts between Sep 22 and Oct 6", so the owner does not leave the inbox to answer it

#### Scenario: A later import removes a question
- **WHEN** an import covers the dates a question was waiting on and the evidence now settles it
- **THEN** the question disappears without an answer and appears in Handled for you if the app linked or paired it

### Requirement: Ask only what the app cannot settle itself
The inbox SHALL NOT ask about transfers, or about a PayPal-mentioning bank charge while any PayPal purchase within 7 days of it is still waiting for a file. A purchase with no charge found SHALL be silent unless candidates exist under "Offer other debits when a purchase has no charge found"; then it SHALL get one question listing them.

#### Scenario: Transfers raise no question
- **WHEN** two rows pair as a transfer or a row is typed as a transfer, whatever account it names
- **THEN** the inbox asks nothing about them

#### Scenario: Charge waits behind a waiting purchase
- **WHEN** a PayPal-mentioning charge falls within 7 days of a PayPal purchase that is still waiting for coverage
- **THEN** the charge asks nothing until that purchase stops waiting

#### Scenario: No charge found is silent
- **WHEN** every account that could have paid a purchase covers the days around it, nothing links and no candidate exists
- **THEN** the purchase counts at PayPal's CAD amount, no question is raised, and Transactions shows it as "no charge found"

#### Scenario: No charge found with candidates
- **WHEN** a purchase reaches no charge found and a debit of exactly its incoming bank funds, or a PayPal-mentioning charge within 5 percent, lies within 7 days
- **THEN** one question lists those candidates

### Requirement: Pre-select the likely answer without saving it
When evidence supports a likely answer, the question SHALL show it pre-selected and SHALL show each answer's effect before the tap. Nothing SHALL save without an explicit tap. When evidence supports no likely answer, no option SHALL be pre-selected.

#### Scenario: Likely answer is pre-selected
- **WHEN** an unreadable PayPal group contains one merchant row
- **THEN** "It was a purchase" is pre-selected with that row's amount and name, and the group stays unchanged until the owner taps

#### Scenario: No evidence for a likely answer
- **WHEN** a question has no supporting evidence for any option
- **THEN** every option starts unselected

### Requirement: Sort questions by impact
The inbox SHALL sort questions first by how many transactions one answer settles, then by the CAD those transactions add up to, then oldest first. Settled transactions SHALL be the question's own rows plus, for a category or "What was this money?" question, every other unanswered row with the same description that "remember" would cover. Each card SHALL state its impact, for example "Settles 12 transactions, $340.00". "Later" SHALL move a question to the end of the list.

#### Scenario: Larger impact first
- **WHEN** one question settles 12 transactions totalling 340.00 dollars and another settles 3 transactions totalling 900.00 dollars
- **THEN** the first is listed before the second, and each card shows its own count and total

#### Scenario: Ties fall back to amount and age
- **WHEN** two questions settle the same number of transactions
- **THEN** the one with the larger CAD total is first, and equal totals list the older question first

#### Scenario: Postpone a question
- **WHEN** the owner chooses Later on a question
- **THEN** it moves to the end of the list and no financial decision is saved

### Requirement: Answer in place without the list reordering
After an answer, the inbox SHALL open the question that followed it in the list as shown, never one further down. Questions the answer creates SHALL take their sorted place and be marked New. The list SHALL NOT re-sort while the owner answers; it SHALL re-sort on the next visit.

#### Scenario: Answer moves to the next question
- **WHEN** the owner answers the third question in the list
- **THEN** the question that was fourth opens, even if the answer changed other questions' impact

#### Scenario: Answer creates a follow-up question
- **WHEN** an answer makes a new question necessary
- **THEN** the new question appears in its sorted place marked New and the list does not otherwise reorder until the next visit

### Requirement: Offer one bulk card for suggested categories
When 3 or more merchants are waiting with a suggested category, from any import, they SHALL share one bulk card, "N merchants have suggested categories". When 1 or 2 are waiting each SHALL be a single question, and a merchant without a suggestion SHALL always be a single question. The owner SHALL be able to accept all suggestions at once and fix the wrong ones, and accepting SHALL send explicit items for every merchant with its remember choice.

#### Scenario: Backlog arrives
- **WHEN** an import leaves 9 merchants with suggested categories
- **THEN** the inbox shows one bulk card for the 9 and the owner can accept all, or change two categories first and then accept

#### Scenario: Two merchants waiting
- **WHEN** only two merchants are waiting with suggestions
- **THEN** each is its own question

#### Scenario: Later import adds merchants
- **WHEN** a later import brings a merchant without a suggestion
- **THEN** it appears as a single question and does not join the bulk card

### Requirement: Open the bulk card in a list-and-detail layout
The bulk card SHALL open a list-and-detail layout with the merchant list on the left and the selected merchant on the right. On phones it SHALL show the list, then a full-screen detail with a back control.

#### Scenario: Wide layout
- **WHEN** the owner opens the bulk card on a wide screen
- **THEN** the merchant list is on the left and the selected merchant's rows and category choice are on the right

#### Scenario: Phone layout
- **WHEN** the owner opens the bulk card on a phone
- **THEN** the merchant list is shown first, selecting one opens a full-screen detail, and back returns to the list

### Requirement: Show the transaction type with a suggestion when it is unusual
A category suggestion SHALL include the transaction type and SHALL show it only when it is not plain expense or income. Accepting a transfer or contribution type SHALL be how an untyped row becomes typed as one.

#### Scenario: Suggestion is a contribution
- **WHEN** a merchant's suggestion is a savings contribution
- **THEN** the card shows the type beside the category, and accepting it types the row as a contribution so it is excluded from spending without a further question

### Requirement: Ask what unexplained incoming money was
Incoming money that is not paired as a transfer, not typed by a rule such as payroll, and not a merchant refund SHALL get the question "What was this money?" with the answers **Someone paid me back** and **Income** with a category, replacing the plain category question for such rows. Default income categories SHALL be Salary, Interest, Gift and Other income, editable where expense categories are.

#### Scenario: Unexplained e-transfer deposit
- **WHEN** a deposit with no pair, rule or refund evidence is imported
- **THEN** "What was this money?" offers Someone paid me back and Income, with Income's categories from the income category list

#### Scenario: Unanswered money counts as income for now
- **WHEN** an untyped credit has not yet been answered
- **THEN** it counts as income provisionally and its month stays partial, because the question changes totals

### Requirement: Remember income sources and payers
"Income" SHALL offer "remember for future imports", on by default, keyed by description and details. When the details name a person who paid the owner back before, "Someone paid me back" SHALL be pre-selected with matching expenses suggested.

#### Scenario: Remember an income source
- **WHEN** the owner answers Income with category Salary and leaves remember on
- **THEN** later rows with the same description and details are typed as Salary income without a question, while a row with the same description and different details is asked

#### Scenario: Personal payment received through PayPal
- **WHEN** the PayPal parser reads a personal payment received
- **THEN** the inbox asks "What was this money?", as it does for any unexplained incoming money

#### Scenario: Remembered payer
- **WHEN** a deposit's details name a person who paid the owner back before
- **THEN** Someone paid me back is pre-selected with that person's likely expenses suggested, and nothing saves until the owner taps

### Requirement: Ask about unreadable PayPal activity in one shape
A PayPal group the app cannot read SHALL become one inbox question, "We couldn't read this PayPal activity", showing its raw rows in plain words (date, type, name, amount and currency, status) and three answers: **It was a purchase**, **No money moved, ignore it** and **Leave it for now**. The parser's reason SHALL sit behind a "Why can't the app read this?" line.

#### Scenario: Group with a merchant row
- **WHEN** a group fails fee arithmetic but contains a merchant row
- **THEN** "It was a purchase" is pre-selected with the merchant row's amount and name, one line per merchant, and the prefilled amount is the total that left the account when fee arithmetic fails

#### Scenario: Group without a merchant row
- **WHEN** a group is an authorization with nothing behind it, a void that does not add up, an ACH denial without its reversal, or a lone conversion row
- **THEN** "No money moved" is pre-selected

#### Scenario: Leave it for now
- **WHEN** the owner chooses Leave it for now
- **THEN** the group's money stays out of totals, its month stays incomplete, and the question stays in the inbox

#### Scenario: Confirmed purchase behaves like any purchase
- **WHEN** the owner confirms a group as a purchase
- **THEN** its PayPal purchase incoming bank funds, if present, are matched under the normal matching rules, a foreign amount counts at the estimate until linked, and with no PayPal purchase incoming bank funds it is paid from the PayPal balance

### Requirement: Route other unresolved PayPal groups to their own questions
A tie created by funding reconciliation SHALL get the "Which charge paid for X?" question, and a foreign purchase or refund with no CAD value SHALL get the estimate and matching questions. Neither SHALL count as unreadable.

#### Scenario: Funding tie
- **WHEN** funding reconciliation leaves a group unresolved because two charges tie
- **THEN** the inbox asks "Which charge paid for X?" and not "We couldn't read this PayPal activity"

#### Scenario: Foreign purchase without CAD
- **WHEN** a foreign purchase has no CAD value
- **THEN** it counts at the estimate marked "about" and follows the near-charge and "What did X cost in CAD?" questions

### Requirement: Ask about PayPal charges that match nothing
A PayPal-mentioning statement row with no match SHALL count as spending under its own description, marked "waiting for a PayPal export", while PayPal coverage misses the 7 days around it. Once covered and still unmatched, the inbox SHALL ask "What was this PayPal charge?" with the answers **Added to my PayPal balance** (a transfer) and **A purchase** (with a category).

#### Scenario: Charge waits for the PayPal export
- **WHEN** a statement row mentions PayPal and PayPal coverage does not reach the 7 days before and after it
- **THEN** the row counts as spending under its own description marked "waiting for a PayPal export" and asks nothing

#### Scenario: Charge is still unmatched after coverage
- **WHEN** PayPal coverage reaches the 7 days before and after the row and nothing links
- **THEN** the inbox asks "What was this PayPal charge?" and answering Added to my PayPal balance types it as a transfer

#### Scenario: Charge is a purchase
- **WHEN** the owner answers A purchase
- **THEN** the question takes a merchant and a category, and the row counts as spending in that category

#### Scenario: Credit cannot be a balance top-up
- **WHEN** the unmatched row is a credit
- **THEN** Added to my PayPal balance is not offered

### Requirement: Offer other debits when a purchase has no charge found
When a purchase reaches "no charge found", its question SHALL list statement debits within 7 days whose amount exactly matches its incoming bank funds, even without a PayPal mention, when those funds are in CAD. For a CAD purchase it SHALL also list a PayPal-mentioning charge within 7 days and 5 percent, as one "Did this charge pay for X?" question. Picking a candidate SHALL link it; the offer SHALL NOT link automatically or include a charge linked elsewhere.

#### Scenario: Exact debit without a PayPal mention
- **WHEN** a CAD purchase has no charge found and a debit of exactly its incoming bank funds exists within 7 days without any PayPal mention
- **THEN** the purchase's question lists that debit and picking it links it

#### Scenario: Cross-border fee
- **WHEN** a CAD purchase of 9.99 has no charge found and a PayPal-mentioning charge of 10.34 exists within 7 days
- **THEN** "Did this charge pay for X?" offers it, links only on the owner's answer, and the charge asks no question of its own while that question is open

### Requirement: Ask what a foreign purchase cost in CAD
When a card-converted purchase has stopped waiting and no charge links, the inbox SHALL ask "What did X cost in CAD?" with the answers **Keep the estimate**, pre-selected, and **Enter the CAD amount**. Keeping the estimate SHALL close the question and leave the amount marked "about".

#### Scenario: Keep the estimate
- **WHEN** the owner keeps the estimate
- **THEN** the question closes, the purchase counts at the estimate marked "about", and no further question is raised for it

#### Scenario: Enter the CAD amount
- **WHEN** the owner enters 83.50
- **THEN** the purchase counts at 83.50 as entered and the question closes

### Requirement: Show how many purchases wait for a file
There SHALL be no separate waiting list. "Waiting for a file" SHALL be a status in Transactions, and the inbox SHALL show "N waiting for a file" linking to Transactions filtered to that status. A waiting purchase SHALL count at PayPal's CAD amount when PayPal shows one, else at the "about" estimate.

#### Scenario: Statement does not reach the purchase
- **WHEN** a card that could have paid a PayPal purchase has a statement ending before the purchase date plus 7 days
- **THEN** the purchase has the status "waiting for a file" in Transactions, its detail names the card and the uncovered dates, and the "N waiting for a file" count rises by one while the question count on the Inbox link stays the same

#### Scenario: Counted amount while waiting
- **WHEN** PayPal shows a CAD amount for a waiting purchase, or shows only a foreign amount
- **THEN** it counts at PayPal's CAD amount in the first case and at the estimate marked "about" in the second

#### Scenario: A file arrives
- **WHEN** the missing statement is imported
- **THEN** the purchase leaves the status and the count, and links or becomes a question from the new evidence

### Requirement: Show what the app handled and let the owner undo it
The inbox SHALL list, as "Handled for you", the links and pairs the app made without asking, each with a sentence naming the rows. Each SHALL offer "Not right, undo this match", also in the Transactions detail. Undoing SHALL be remembered: that link or pair SHALL NOT be made automatically again, and an undone link gives the purchase "Which charge paid for X?". The owner SHALL be able to undo any answer, which SHALL restore the state before it.

#### Scenario: Automatic link is listed
- **WHEN** a purchase links to its charge automatically
- **THEN** "Handled for you" shows a sentence naming the purchase, the charge and the account

#### Scenario: Undo an automatic link
- **WHEN** the owner undoes a link from Handled for you or the Transactions detail
- **THEN** that purchase and charge are never linked automatically again and the purchase gets "Which charge paid for X?" with the other candidates listed

#### Scenario: Undo an answer
- **WHEN** the owner undoes a saved answer
- **THEN** the question and every derived total return to their state before the answer

### Requirement: Return an undone transfer pair to ordinary rows
Undoing an automatic transfer pair SHALL return both rows to ordinary rows: the outgoing row counts as spending and gets a category question, and the incoming row gets "What was this money?". If they were a transfer after all, the owner types one of them and it is settled by its type.

#### Scenario: Undo an automatic pair
- **WHEN** the owner chooses "Not right, undo this match" on a pair
- **THEN** both rows become ordinary rows and a later import does not pair them again; the outgoing row counts as spending and gets a category question, and the incoming row gets "What was this money?"

#### Scenario: Pair was a transfer after all
- **WHEN** the owner undoes a pair and then types one of the two rows as a transfer
- **THEN** that row is settled by its type, as income-and-savings specifies, and no automatic pair is made again
