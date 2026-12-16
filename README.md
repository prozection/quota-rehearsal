# Quota Rehearsal

See how a proposed GitHub Actions schedule would affect a shared API quota. Compare peak demand, find the workflows contributing to crowded windows, and test the smallest permitted schedule change.

[Open the live demo](https://prozection.github.io/quota-rehearsal/) · [Download the offline HTML](https://github.com/prozection/quota-rehearsal/releases/latest/download/Quota-Rehearsal.html)

![Quota comparison showing an overload and a two-minute schedule change](docs/preview.png)

## Quick start

1. Open the demo and use the built-in example, or select **New plan**. Import GitHub Actions YAML files into the current or proposed plan. Each import replaces the selected side. Files with the same name share a request profile. On the first import, when the other side is empty, the app copies the schedules to both sides.
2. Enter each workflow’s estimated API request count and the number of seconds after it starts when it sends those requests. Leave the cron field blank for any plan that excludes the workflow. Set the maximum number of minutes each workflow can move earlier or later.
3. Set the shared quota, window type and length, and maximum start delay. Use **Reserve** to leave capacity for other traffic.
4. Select **Run simulation**. Review the busiest window and the workflows contributing to it. Apply the suggested shift to the proposed plan or copy the cron values into your workflow files. The app marks incomplete request profiles and counts only the workflows it can model.
5. Use **Download profile** to save your inputs to JSON and **Open profile** to reuse them later.

The example uses a rolling limit of 60 requests per minute. The proposed plan peaks at 75. Moving one workflow two minutes later lowers the modeled peak to 40, including its configured delay range.

## What the simulator models

- Each workflow has one daily UTC cron, such as `15 9 * * *`, and sends one batch of requests per run. YAML imports require one `on.schedule` entry. Multi-schedule, weekly and non-UTC files produce an explicit validation message.
- Rolling windows advance in one-second increments. Fixed windows are aligned to midnight UTC. Each window includes its start and excludes its end.
- For the delayed result, each workflow can start independently within the selected delay range. The result describes that model and the estimates you provide. GitHub’s scheduling behavior and secondary API limits are governed by its own rules. [GitHub schedule event](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule) · [GitHub REST API rate limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api)
- The search minimizes the number of changed workflows, then the total absolute shift in minutes. The report indicates when the search reaches its candidate limit.
- Files and calculations stay in your browser. Applying a suggestion edits the proposed plan in the page. Downloaded JSON profiles contain workflow names, schedules, and estimates.

## Development

Requires Node.js 22.12 or later.

```sh
npm ci --ignore-scripts
npm test
npm run dev
npm run build
```

The build produces a self-contained `docs/index.html`. Open it directly in a browser to use it offline. To deploy a fork on GitHub Pages, choose **Settings → Pages → Deploy from a branch**, then select **main** and **/docs**. [GitHub Pages publishing docs](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)

Licensed under the [MIT License](LICENSE). The standalone HTML includes third-party notices.
