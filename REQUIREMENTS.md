# Product Requirements
 
## Overview
 
Viatica is a simple tool for Emilio and his fiancée to track their spending while traveling as digital nomads. The focus is capturing each expense in under 10 seconds, by text message in a Telegram group, and knowing at any moment how much they can still spend today.
 
### Why Viatica
 
The name comes from the Latin *viaticum*: the money and provisions a traveler carried for the journey. That is exactly what the product tracks: how much is left to spend on each day of the road.
 
## Goals
 
- Extremely fast, frictionless expense logging in natural language.
- Shared visibility: each person sees what the other spent in the group.
- Monthly budget automatically converted into a daily limit.
- Data stored in a structured way to generate insights later.
- Minimal cost (about 5 dollars a month) and an architecture that can grow.
 
## Out of scope (v1)
 
- Voice messages and receipt photos.
- WhatsApp (evaluated and dropped because group bots are hard to build there).
- A dedicated app or web dashboard.
- Splitting each expense between the two: each expense only records who paid. The agreed share of the expenses only answers who pays next (FR13).
- Logging income (salary, refunds as income): expenses only.
- Automatic summaries: on demand only. Data export (CSV) is also deferred.
 
## Architecture
 
- **Interface:** Telegram bot (created in BotFather) added to the couple's group.
- **Backend:** custom Node service on Railway, receiving messages via webhook.
- **AI layer:** Vercel AI SDK with Claude Haiku (claude-haiku-5-5), paid with the Max plan's monthly API credits (100 dollars a month), returning a typed object. Fallback: Gemini Flash-Lite on the free tier. Switching models is a one-line change.
- **Database:** Postgres in the same Railway project.
- **Exchange rates:** Frankfurter API, free and keyless.
- **Scheduling:** Railway cron to fetch daily exchange rates.
- **Advanced analysis:** queries run directly on Postgres through the read-only user. The Grok API is billed per use, separately from the subscription.
 
### Main flow
 
1. A user posts in the group, for example: "spent 15 reais on lunch".
2. The backend receives the message, identifies the author and ignores anyone who is not one of the two authorized users.
3. Simple-format messages (e.g., "25 eur lunch") can be handled by a parser without calling the LLM.
4. Otherwise, the LLM classifies the intent and extracts the data as JSON.
5. The amount is converted to the base currency, the Brazilian real (BRL), saved to Postgres, and the bot replies with a confirmation and how much is left for the day.
 
## Functional requirements
 
### FR1 — Intent classification
 
Each message is classified into a typed action (intent): ADD_EXPENSE, EDIT_EXPENSE, DELETE_EXPENSE, SET_BUDGET, SET_TIMEZONE, GET_TIMEZONE, GET_BALANCE, GET_SUMMARY, LIST_EXPENSES, SET_SPLIT, GET_SPLIT, WHO_PAYS and HELP. Messages that don't fit are ignored or answered with help. When the classifier fails on a new message, the bot replies that it did not understand and points to /help. `/start` and `/help` (also `/start@botname`) always reply with the help text, without the classifier.
 
### FR2 — Add expense
 
- Extract amount, currency, category, description, author and date (default: now). The description never repeats the amount, currency or date; one with nothing else left is the category's Portuguese name. If the message has no currency, nothing is saved: the bot asks for the currency by replying to the message (e.g., "Which currency of uber (20)? Reais, euros, dollars…", naming each item without one). The answer only counts as a reply to the bot's question, sent within 10 minutes; then the expense is recorded. The answer may name any currency (e.g., "pesos argentinos", "ARS"); one the bot cannot read is answered with a request for the name or code, and the question stays open. After 10 minutes the request expires and the message is discarded; a late reply to the question is told the question expired.
- A zero or negative amount saves nothing and gets a reply that the amount must be above zero; for a negative one the reply points to refunding by replying to the expense's confirmation.
- A date that does not exist on the calendar ("31/02", "31 de fevereiro") saves nothing and gets a reply naming it and asking to send the expense again with the right date.
- A message with several expenses (e.g., "lunch 50 reais and uber 20 reais") creates one expense per item, confirmed together in a single reply.
- The author is the sender, unless the message says the other user paid (e.g., "Duda paid for dinner, 60 reais"): then that item is recorded under them and its confirmation line ends with "· pago por <name>". The LLM gets the users' stored names and maps nicknames to them; a name that matches no user (ignoring case and accents, on the full stored name or its first word) leaves the sender as author. Questions about the message (currency, dates) are still asked to and answered by the sender.
- Convert to Brazilian reais (BRL), the base currency, keeping the original amount, the original currency and the rate used.
- Reply with a short confirmation, the day's remaining balance and the month's remaining balance.
- Store the ID of the bot's confirmation message with the expense.
- With no budget set, expenses are recorded normally and the confirmation says "No budget set".
 
### FR3 — Edit expense
 
- If the user replies to the bot's confirmation (e.g., "actually it was 20"), edit exactly that record.
- If the user edits the original message in Telegram (edited_message event), the linked expense is updated with the new data.
- If the edited original message no longer reads as an expense, the bot asks to delete its live expenses (FR4 confirmation); if it reads as a different number of expenses, nothing changes and the bot explains the counts and suggests deleting or replying to a confirmation.
- Editing the message a currency or dates question was asked about, while the question is open, answers it: the edited text is handled as a new message.
- An edit can also change who paid ("a Duda que pagou", "eu paguei"): the expense moves to that user, named the same way as in FR2. An edited original message that no longer names another payer moves it back to the sender.
- If it's neither a reply nor an edit, the LLM receives the author's expenses from the last 31 days, newest first, up to 100 (with IDs) and picks which one to change.
- When there's ambiguity, the bot confirms which record it will change before applying it.
- Partial refund (e.g., a cancelled flight with part of the amount returned): edit the expense to the net amount. Full refund: delete the expense (FR4).
- Expenses from closed months can't be edited or deleted. Advance purchases for future months remain editable.
- A new expense whose usage starts in a closed month is refused: nothing from that message is saved and the bot says the month is closed.
- A usage period written without a year is its occurrence closest to today, so a stay of "14/02 a 14/03" sent in December is next February, not a closed month.
 
### FR4 — Delete expense
 
- Same identification logic as FR3.
- Soft delete, preserving history.
- Confirmation required before deleting. A reply to the question answers it. A plain "sim"/"não" answers only when the author's latest open question is that delete question and it was asked within the last 2 minutes. Asking a new delete question replaces the author's older ones. A plain number answers a "which expense" question the same way, and a number out of range is asked again; a delete question also accepts several numbers ("1 e 2") and asks one confirmation for all of them. The reply names what was deleted.
 
### FR5 — Monthly budgets with effective dates
 
- The user sets a budget and its starting month (e.g., "from January on, our budget is 15 thousand").
- A zero budget is refused and nothing is saved.
- The budget applies to every following month until a new budget is set.
- A month's budget is the most recent record whose effective date starts on or before that month.
- Changing the budget doesn't rewrite past months: a budget starting before the current month is refused.
- When a later budget already exists, the confirmation says until when the new one applies and that the later one takes over.
 
### FR6 — Daily limit
 
- Dynamic calculation: (month's budget − all expenses allocated to the month by usage date, including future nights already paid) ÷ remaining days, including today.
- This way, a more expensive day is spread across the rest of the month. When the day's limit is exceeded, the excess reduces the following days: confirmations then show the month's remaining balance and the new daily limit for the rest of the month instead of the day's balance. The exceeded warning appears only when the confirmed expense counts on today, so an expense for another day does not repeat it. The bot also warns once when the month's spending reaches 80% of the monthly budget.
- Shown in every confirmation and on request ("how much is left today?"). The on-request answer also states the month's budget and what is already committed, and, while today is overspent, the new daily limit for the rest of the month (nothing extra on the month's last day).
 
### FR7 — Queries and summaries
 
- Day and month balance on demand. The daily balance exists only for today: a question about another day gets a note saying so, then the usual answer. A question about another month (e.g., "how much can we spend in January?") gets that month's budget, what is already committed to it and what is left, with no daily figure.
- Summaries are per month only: a question naming a day (e.g., "how much did we spend today?") gets a note saying so, then the summary of that day's month.
- Summaries on demand only (e.g., "month summary"), with totals per person and per category, for the current month or the month the question names (e.g., "January summary"). No summary is sent automatically.
- A question about one category and/or one person (e.g., "how much did we spend on food?", "how much did Duda spend?") gets only that total for the current month or the month the question names. The person is matched to a registered user's name, nicknames included.
- "Latest expenses" lists the group's 10 most recently logged expenses, newest first, each with its day (first to last day for a stay), description and amount, plus `pago por <name>` when someone other than the asker paid.
- A month named without a year is its occurrence closest to today.
 
### FR8 — Categories
 
Fixed list, shown to users in Portuguese: alimentação, transporte, hospedagem, lazer, compras and outros. The LLM always picks one of them and, when in doubt, uses outros. In code and in the database, the values are food, transport, lodging, leisure, shopping and other.
 
### FR9 — Time zone
 
- A single time zone for both users defines when the day starts and ends.
- Changed by messaging the bot (e.g., "we're in Lisbon now"), via the SET_TIMEZONE action. Asking which time zone is set (GET_TIMEZONE) answers with the current zone and its local time.
- Expenses store timestamps in UTC; each expense's day is computed in the time zone in effect when it happened.
 
### FR10 — Exchange rates
 
- A daily cron fetches rates from Frankfurter and saves them to the exchange_rates table.
- Each expense uses the saved rate for its date, without depending on the API at logging time.
- No saved rate (expense with a past date): fetch the historical rate from Frankfurter. If that fails, save the expense with conversion_status = pending and convert it later.
- Correcting the amount in reais (e.g., "actually it was 132 reais") records that expense's effective rate, including the card's spread and the IOF tax.
 
### FR11 — Advance purchases (accrual)
 
Expenses count in the period they are used, not on the purchase date. E.g., flights and an Airbnb bought in February for April count against April's budget.
 
- Each expense stores the purchase date and the usage period (usage_start, usage_end). With no future date in the message, the usage period is the purchase day.
- Stays are spread per night. E.g., an Airbnb from 4/20 to 5/20 counts 10 nights in April and 20 in May, spread over the days of the stay.
- A nightly price ("300 euros por noite de 20 a 25 de dezembro") is multiplied by the nights of the stay (check-out day excluded); without dates, the bot asks for them.
- A flight (the air ticket itself, one way or round trip) is spread over the stay at the destination, like a stay: from the outbound day up to the day they leave, which does not count. A round trip ends on its return day, also when its two flights are logged as separate items (the outbound one is spread until the return). A one-way flight ends on the day the message names ("ficamos até 10/04") or after the length it names ("vamos ficar uns 3 meses": calendar months, a missing day landing on the month's last day; weeks, days and years too). When a message names both, the day wins. Buses, trains, ferries, rides and flight extras (baggage, seat, insurance, fees) keep a single day.
- A flight with no stay, or with one that does not end after its outbound day, is not saved: the bot asks "Até quando vocês ficam? Ex.: 3 meses ou até 10/04" (or "Quando é o voo e até quando vocês ficam? Ex.: 15/01, 3 meses" when its day is unknown too), like the dates question: a reply within 10 minutes, after the currency question when the currency is missing too, and holding the message's other items until answered. An answer without a readable stay ("não sei") gets "Pode ser uma estimativa, dá para corrigir depois." with an example, and the question stays open. A flight whose outbound day falls in a closed month is refused before asking.
- The stay is optional to correct: replying to the confirmation ("na verdade ficamos até 22/02", "ficamos 2 meses", "o voo é dia 20/01") or editing the original message changes it, keeping the amount. A correction that would end the stay on or before its start keeps the stored one. Flights logged before this rule keep their single day until corrected.
- The LLM extracts the period from the message (e.g., "Airbnb Lisbon 4200 reais from 4/20 to 5/20"). If the period is vague (e.g., "Airbnb April"), the bot asks for the dates, as it does with the currency. The answer may use numbers ("1/02 a 28/02") or month names ("de 1 a 28 de fevereiro"); a reply to the question that is neither dates nor another request gets a "dates not understood" reply with an example, and the question stays open.
- The confirmation of a future expense shows the usage month and how much is already committed in it (e.g., "Logged for April. April already has BRL 7,300 committed out of BRL 15,000"). A line whose usage is not exactly today (group timezone) and starts in the current month or earlier shows its day after the description (e.g., "Registrado: R$ 80,00 · alimentação · jantar · 11/12"), with the year when it is not the current one; a stay shows its period ("20/12 a 25/12"). Future months keep the committed line instead.
- The 80% alert also applies to future months and fires at the time of the advance purchase.
- The purchase date is kept for a future cash-flow report (how much left the account each month).
 
### FR12 — MCP server for reports

- An MCP endpoint (`/mcp`, Streamable HTTP) lets Grok read the data to write reports. Read-only tools only, never free-form SQL: `get_monthly_summary` (a month's total, per person and per category, budget, committed and left), `list_expenses` (a month's expenses, optionally one category or one person), `get_budgets` (every budget set) and `get_today_balance` (today's limit, spent and left, and the month's balance).
- Figures match the bot's: expenses count in the month they are used, months default to the group's current one, amounts are BRL numbers (1234.5 for R$ 1.234,50).
- Requests need `Authorization: Bearer <MCP_TOKEN>`; anything else gets 401. The tools read through the read-only Postgres user (`MCP_DATABASE_URL`). With neither variable set the endpoint does not exist.

### FR13 — Agreed share and who pays next

- A message such as "eu pago 70% e a Duda 30%" sets each person's share of the expenses, in whole percentages, from the month it names on (no month: the current one; a month without a year: its next occurrence, the current month included). A share left out goes to the one person not named ("eu pago 60%" gives Duda 40%). The shares must add up to 100%; otherwise the bot says so and saves nothing. A split that does not say whose each share is ("divisão 70/30"), or names someone who is not a user, is not saved: the bot asks who pays each share. A split starting before the current month is refused.
- A month's split is the latest one effective on or before it, the last set winning within the same month. The bot confirms the split it stored ("Divisão a partir de dezembro de 2026: Emilio 70%, Duda 30%."), and "qual a divisão?" shows the current month's.
- "quem paga?" names the person furthest below their share of what the current month counts (expenses by the portion used in the month, as in FR6 and FR7; pending conversions left out and counted), with each person's percentage and amount: "Duda paga. Este mês Emilio pagou 100% (R$ 1.000,00) e Duda 0% (R$ 0,00); a divisão é 70/30." When each one's percentage, rounded half up, equals their share, or nothing was spent, either can pay. Imbalances do not carry over to the next month.
- With no split for the current month, both questions ask for one instead of assuming 50/50.

## Data model (initial)
 
- **users:** id, telegram_user_id, name. Only the two users registered here can use the bot.
- **budgets:** id, monthly_amount, base_currency, effective_from (first day of the month), created_at, created_by.
- **expenses:** id, user_id, original_amount, original_currency, base_amount, exchange_rate, conversion_status, category, description, purchased_at, usage_start, usage_end, telegram_user_message_id (unique, prevents duplicates), telegram_bot_message_id, deleted_at, created_at, updated_at.
- **pending_requests:** id, user_id, type (currency or dates), original_message, telegram_bot_message_id, expires_at (10 minutes), created_at.
- **exchange_rates:** date, currency, rate_to_brl, source.
- **settings:** timezone, updated_at, updated_by.
- **splits:** id, user_id, percent, effective_from (first day of the month), created_at, created_by, telegram_user_message_id (one split is the rows of one message).
- **expense_history** (optional): expense_id, field, old_value, new_value, changed_at.
 
## Non-functional requirements
 
- Logging in under 10 seconds, from sending the message to the confirmation.
- Target cost: Railway Hobby plan; AI covered by the Max plan credits. If the credits run out, the API stops until the next month, with no extra charge.
- Only respond to the two authorized users (telegram_user_id allowlist); messages from anyone else are ignored.
- Bot privacy mode turned off in BotFather, so the bot receives every group message, not just commands.
- Idempotency: Telegram resends webhooks when the API is slow or fails. Already-processed messages (same telegram_user_message_id) are ignored.
- Postgres backup: confirm Railway's backup or schedule a weekly pg_dump.
- API keys in environment variables. Create a read-only Postgres user from the start for future integrations (front-end, Grok Bot, MCP).
 
## Decisions made
 
- AI layer: Claude Haiku via the Max plan credits, with Gemini Flash-Lite as fallback.
- Base currency: Brazilian real (BRL). A message without a currency isn't recorded: the bot asks for the currency or discards the message.
- Exchange rates: Frankfurter, with the daily rate saved in the database.
- Categories: fixed list.
- Expenses aren't split; each one records only who paid. An agreed share per person, by month, answers who pays next (FR13).
- Expenses only; income is out of scope. Refunds become an edit (partial) or a deletion (full).
- Dynamic daily limit. Expenses count in the month of use, not the month of purchase.
- Alerts: when the day's limit is exceeded and when the month reaches 80%.
- Summaries on demand only.
- Time zone configurable through the bot.
- Access restricted to the two of them. Closed months are locked for editing.
- MCP: a few read-only tools over HTTP for Grok, reading through the read-only Postgres user (FR12).
 
## Next steps
 
1. Create the bot in BotFather, turn off privacy mode and create the group.
2. Deploy the Node backend and Postgres on Railway.
3. Create the tables.
4. Build the add-expense flow and test it.
5. Implement budgets, editing and deletion.
6. Add the exchange-rate cron and the budget alerts.
