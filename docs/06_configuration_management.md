# 6. Configuration Management: Git and CI

## Repository practices present

- The repository uses Git and has a `v0.2.0` tag.
- Many commits use clear, conventional-style messages, including feature and
  fix prefixes.
- `CONTRIBUTING.md` defines branch prefixes such as `feat/`, `fix/`, and
  `docs/`.
- GitHub Actions is configured in `.github/workflows/ci.yml` for lint,
  typecheck, build, frontend/backend tests, and Docker builds.

## Required evidence still to collect

At the repository check on 2026-11-23, the local branch list contained only
`main`, and the GitHub pull-request query returned no PRs. The rubric's review
requirements are therefore not evidenced yet.

| Assignment evidence                     | Current record                                                                     | What to attach before submission                                                                    |
| --------------------------------------- | ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Feature branches with naming convention | Convention exists in `CONTRIBUTING.md`; no feature branches are currently visible. | Screenshot or links for feature branches and their branch names.                                    |
| One accepted PR                         | No PR found at the last check.                                                     | Link to an actually reviewed and merged PR.                                                         |
| One rejected or revised PR              | No PR found at the last check.                                                     | Link to a PR where review requested changes and the author revised it, or to a rejected PR.         |
| Merge conflict and resolution           | No conflict-resolution note was found.                                             | A truthful short note or screenshot describing the conflicting files, resolution, and verification. |
| Meaningful commits                      | Commit messages and a release tag are present.                                     | Include a short `git log --oneline` screenshot in the report.                                       |

Do not create fake reviewer comments or claim a conflict that did not happen.
The assignment asks for process evidence, so collect it through real branches
and reviews on the remaining work.

## Suggested PR workflow

1. Create a focused branch, for example `docs/assignment-requirements`.
2. Open a PR that describes the requirement, implementation, and verification.
3. Ask a classmate or instructor for review and keep the review discussion.
4. Address review comments in follow-up commits and merge only after checks pass.
5. For the required revised/rejected PR, preserve the actual review and response.
6. If a real conflict occurs, record its cause and resolution in the report.

## CI result

The workflow is configured, but the latest observed run failed before tests at
the frontend lint step. Do not call CI “passing” until a later workflow run is
green. The current run is linked from [Testing](05_testing.md).
