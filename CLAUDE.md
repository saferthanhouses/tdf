## git workflow
- Never commit directly to `main`. At the start of a task, create a branch off
  up-to-date main named `<project>/<type>/<short-description>` (e.g. `barnbooks/feat/pg-backups`, `farm-site/fix/login-timeout`).
- Commit as you go, after each logical, working step. Use Conventional Commit
  messages with the name of the project included after the commit type (`feat: ...`, `fix: ...`, `chore:`...). Run lint/tests before committing.
- When the task is complete: push with `git push -u origin <branch>`, then open a
  PR with `gh pr create`. Write a clear title, a summary of the changes, and a test plan.
  Do not merge. I will review.
- Never force-push to main or rewrite pushed history without asking.

## backend code structure
- Backend services (e.g. `apps/farm-api`) use a Controller-Service-Repository + DTO
  layout of plain functions, not classes: one folder per feature (see `apps/farm-api/src/orders/`).
  - `<feature>.controller.ts`: Hono routes only. Validate the request against the DTO
    schema, call the service, and map errors to HTTP statuses.
  - `<feature>.service.ts`: business rules. Owns transactions and locking; no HTTP.
  - `<feature>.repository.ts`: every database query. Functions take the db or a
    transaction, so the service decides what runs together.
  - `<feature>.dto.ts`: request schemas (zod) and response types.
  - `<feature>.mapper.ts`: database rows to response shapes, and request to rows.
  - `<feature>.config.ts` for env settings; adapters for outside services (e.g.
    `sold-out.ts`, `payments.ts` for Square) sit beside them.
- Put error messages and magic values in named constants. Avoid long inline ternaries
  in return blocks; build the value above.
- Keep lines to 100 characters: format with Prettier (`apps/farm-api/.prettierrc.json`).
- Older modules (e.g. `src/runs.ts`, `src/subscribers.ts`, the admin) predate this:
  move them over when a task touches them, and say so in the PR.
