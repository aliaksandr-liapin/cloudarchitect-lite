# Second opinion

The [checks](05-checks.md) are fixed rules: they catch what a pattern can describe, the same way
for every design. A **second opinion** is different: an AI model reads your diagram, its
requirements and its checks, and gives advice that only makes sense for this app. The window says
it in one line: _AI advice for this app, based on its requirements and AWS facts. Can be wrong;
you decide._

It works on any diagram, generated or drawn by hand. The public demo has no AI, so its button is
greyed out there. Instead, the demo's sample opens with an example: a real second opinion that Claude
Haiku 5.5 gave on that sample, recorded with a self-hosted install and marked as an example in the
window. You can read it, select what it points at, and mark it done or dismiss it, all in your
browser.

## Ask for one

Click **Get a second opinion** in the toolbar (or the same button in the Second opinion window).
It uses the model chosen in the **AI model** window, is charged like a generation and counts
towards the same daily and monthly limits. While the AI works, a banner over the top of the canvas
says _Getting a second opinion…_ with the model doing it and the seconds so far, and its **Cancel** stops the request; the
button shows a small spinner. The button is greyed out, with the reason on hover,
when there is no diagram yet or the AI service is not set up.

The AI provider receives the diagram, the requirements, the current checks and the earlier advice
in this project, nothing else: see [AI models, limits and privacy](08-models-limits-privacy.md).

## Questions first

Good advice needs facts: how busy the app is, how tight the budget is, who runs it. When the
project does not say, the AI asks up to three questions before it gives any advice. A diagram
drawn by hand, with no description, usually gets questions; a generated one often does not. A diagram without any requirements always gets questions
first.

![Questions before the second opinion](images/opinion-questions.png)

Pick a suggested answer, type your own, or leave a question at **Skip**. **Skip questions** skips
them all. **Continue** asks for the advice.

- Each answer is saved as a requirement (`C-traffic-pattern`, for example), so later second
  opinions and generations see it too. Saving answers is a normal edit: Undo takes them back.
- The AI is told which questions you skipped. It does not guess those answers; where they limit
  the advice, it says what it could not judge.
- If you skip every question and nothing else in the project gives the advice a basis, the result
  is _Not enough known about this app to give specific advice._, followed by the skipped topics.
- If the AI has nothing app-specific to add, the result says so: _Nothing app-specific to add.
  Checks: n open._ That is a valid answer, not an error.

## Reading the advice

The Second opinion window opens with the result. Each piece of advice has an area (cost,
reliability, security, operations, or fit to the requirements) and four parts:

![The Second opinion window open over the canvas](images/opinion-window.png)

- **Noticed**: what the AI saw in this design.
- **Why here**: why it matters for this app in particular.
- **Action**: what to do about it.
- **Based on**: the evidence. A requirement, with its text; a verified AWS fact from the catalog,
  with a **Source** link to the AWS page it was checked against; the components it applies to;
  and documentation links.

![One piece of advice with its evidence](images/opinion-item.png)

Advice that rests on no requirement and no verified fact is dropped before you see it: naming a
component or a documentation page is not enough. Links come only from the catalog, never from
the AI's text. If you later delete a requirement the advice cites, it shows as
`R3: removed requirement`.

Click an item's title to select the component it is about; the canvas pans to it. On the canvas,
a component with open advice has a purple speech-bubble marker with the count on its top-left
corner (check markers are round, on the top-right). Click it to open the Second opinion window.
Details lists the selected component's advice, labelled **Advice**, next to its checks, labelled
**Check**.

![A component with two pieces of advice](images/advice-marker.png)

![Advice in Details](images/details-advice.png)

## Done, dismiss and reopen

- **Done**: you acted on it.
- **Dismiss**: you disagree, or it does not apply. You are asked why (optional, up to 500
  characters). The AI sees the reason next time and will not bring the advice back.
- **Reopen** puts a done or dismissed item back to open.

![Dismissing with a reason](images/opinion-dismiss.png)

These are not undo steps, and Undo never removes advice: you paid for it, so it stays. Undo
still takes back the answers you gave to the questions; the advice that cited them then shows the
requirement as removed.

## Outdated advice

Advice is about the diagram as it was when you asked. When a component, connector or requirement
an open item cites is changed or deleted, the item shows as **outdated**: _The diagram changed
here since this advice._ Its canvas marker turns dashed.

Ask again after you change the design. The AI sees all earlier advice with its status, does not
repeat it, and marks the open items your changes have addressed as done (_Resolved by a later
second opinion_). The window lists every second opinion since the last generation, newest first, each headed with
its date and the model that gave it; every piece of advice also names its model on the right, so
advice from different models stays easy to tell apart.

The app also checks every new piece of advice against the earlier ones, in case the AI repeats
itself in other words. Advice counts as the same when it is in the same area (cost, security and so
on) and points at the same component, connector, container or AWS fact:

- **Same as advice you dismissed:** left out. Your decision stands.
- **Same as advice marked done:** left out while those components are unchanged; shown again once
  you change them.
- **Same as open advice from another model:** not added twice. The earlier advice shows _Also raised
  by GPT-6.1 Sol · OpenAI_, for example: two models agree.
- **Same as open advice that is outdated:** the new advice is shown and the old one is closed
  (_Replaced by newer advice_).

A second opinion that only repeated earlier advice says so, for example _Nothing new. Agreed with 1
piece of earlier advice. 2 repeats of earlier advice left out._

Advice is part of the project: it is in the exported JSON. A new generation starts with none;
the diagram it replaces is kept in [Versions](06-versions-import-export.md) with its advice.

## Checks vs second opinion

|                   | Checks                                      | Second opinion                                 |
| ----------------- | ------------------------------------------- | ---------------------------------------------- |
| Who decides       | 26 fixed rules (VR-001 to VR-026)           | An AI model                                    |
| When              | After every edit, automatically             | When you ask                                   |
| Cost              | Free                                        | One AI call (two with questions), on your key  |
| Same every time   | Yes                                         | No: it can vary, and it can be wrong           |
| What it can catch | A pattern problem any design could have     | A problem that depends on what this app does   |
| Based on          | The diagram                                 | Requirements, verified AWS facts, your answers |
| On the canvas     | Round marker, top-right, red, amber or blue | Purple speech bubble with a count, top-left    |

Take an online bookstore: about 2,000 visitors a day, card payments through Stripe, most
customers in the EU.

- **Checks** catch what a pattern describes. The function that processes orders from a queue has
  no dead-letter queue (VR-004), so a failing order would be retried and then lost. Any app with
  that queue gets the same check.
- **A second opinion** catches what only this app makes true. A Multi-AZ Aurora cluster is
  oversized for 2,000 visitors a day; a single small instance would do. Stripe retries its
  webhooks, so the payment handler must be idempotent or a retry ships the same order twice. The
  customers are in the EU but everything runs in us-east-1: slower pages for them, and a question
  for your data-protection rules. No fixed rule can say any of this, because each depends on the
  traffic, the payment provider or where the customers are.

Use both: the checks keep the design sound, the second opinion asks whether it fits the app.
