# Workflow

Universal graph primitives: `Block`, ports, `link`/`unlink`, `Runtime`,
`WorkflowContext`, `Composition` and standard blocks. The plugin does not own
agents, sessions, graphs or a global Runtime.

`apply()` only provides the formal Cordis dependency `workflow`. Consumers can
use `export const inject = ["workflow"];` and import primitives from `index.ts`.
