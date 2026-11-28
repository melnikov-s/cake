# Delta PR tracker fixture

The checked-in HTML is also used by Cake's widget-composer visual capture. The Delta PR tracker tests exercise this widget's own logic, not Cake's widget host. From the Cake checkout, run them separately:

```sh
pnpm validation:run -- vitest run --config tests/fixtures/widgets/vitest.config.ts
```
