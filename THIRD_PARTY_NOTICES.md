# Third-party notices

Code in this repository that is derived from other projects, with its licence. npm and Cargo
dependencies carry their own licences in their packages and are not listed here.

## herdr-core

- Source: https://github.com/herdrdev/herdr-core
- Licence: Apache License 2.0 (https://www.apache.org/licenses/LICENSE-2.0)
- Used in: `crates/hive5-core/src/herdr_live.rs` (module `hc`, functions `encode` and
  `read_frame`): the client side of herdr-core's framed wire format
  (`[channel u32 LE][kind u8][len u32 LE][payload]`), following
  `crates/herdr-core/src/wire.rs`. Modified: Hive5 caps the frame size with its own limit and
  uses its own error messages.

## Ideas only (no code)

- an Apache-2.0 project (Apache-2.0, https://github.com/an Apache-2.0 project): ideas for the Inbox and the channel
  document (docs/PLAN.md §15.1).
- herdr / herdr-app (Apache-2.0): UI patterns for agent status (docs/PLAN.md).
- a noncommercial project (PolyForm Noncommercial): ideas only; no code, assets or copy are taken (D6).
