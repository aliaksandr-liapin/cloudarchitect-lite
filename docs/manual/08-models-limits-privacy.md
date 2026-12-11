# AI models, limits and privacy

## Choosing a model

**AI model** in the toolbar compares the models setup enabled, per provider: review score, checks
passed, cost per design and typical wait. Press **Use** under a model to generate (and get a
[second opinion](07-second-opinion.md)) with it. Models
that setup left off are shown but cannot be chosen.

![The AI model window](images/model-window.png)

How the models were measured: [benchmark report](../product/phase3-provider-benchmark.md).

## Spending limits

Setup sets requests per minute and daily and monthly spending limits, counted across all providers
together. A second opinion counts like a generation. When a limit is reached, generation and
second opinions stop with a message; editing, checking and export
keep working. To change the limits, re-run setup
([installation guide](../operations/installation.md#re-running-setup)). Also set a spend limit in
your provider's own console.

## Privacy

- Your API keys stay in the app's Docker volume. They are never logged, never sent to the browser,
  and sent to no one but their own provider.
- Your description, answers and requirements go only to the AI provider you generate with.
- A second opinion sends the current diagram, its requirements, its checks and the earlier advice
  in the project (with your dismiss reasons) to the AI provider you chose, and nowhere else.
- Projects stay in your browser.
- The app has no login and listens only on this computer (`127.0.0.1`). Do not expose it on a
  network without an authenticating proxy in front.
- No accounts, no telemetry.
