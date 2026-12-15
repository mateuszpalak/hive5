# Agent mascots

Plush bee mascots for agents, from the same felt world as the startup splash (`public/splash/`).
They are resolved in `src/ui/mascots.ts` (`resolveAgentAvatar`) and rendered by `Avatar` (`kind="agent"`)
on agent cards, the agent page, chat (messages, mentions, DMs), marketplace agent cards and the dashboard.

## How resolution works

1. An avatar that is an image URL (`https://…`, `/…`, `data:`) is shown as is.
2. A catalog agent (matched by its slug when the avatar is empty, or by its catalog emoji, since many lists carry no slug)
   shows `/mascots/<slug>.webp` **if the slug is listed in `MASCOT_ART`** in `src/ui/mascots.ts`.
   Otherwise it shows `default.webp` (the placeholder bee) with the role emoji as a small badge.
3. 🐝 is the plush bee itself (`default.webp`).
4. An agent with no avatar at all, or with an emoji that is not a catalog agent's, gets the plain bee
   `default.webp` without props (D121), instead of initials.
5. A slug with its own art wins over another catalog agent's emoji (the Guide and Product Discovery both carry 🧭).

**When you add a file, add its slug to `MASCOT_ART`.** There is no runtime existence check, so the app never
requests files that are not there.

**The living mascot (D120)**: the art has no wings. `Avatar` draws two felt wings behind it (`.mascot-wing` in
`src/ui/mascot-mood.css`) that sway at rest and buzz while the agent works. Agents show this plush bee at 40 px
and up; smaller sizes use the geometric bee.

## Files

| File | Status | Agent (catalog) | Role prop |
| --- | --- | --- | --- |
| `default.webp` | in place | every agent without its own art, 🐝 (D121) | none |
| `default-1.webp` … `default-6.webp` | in place | no longer picked for agents (D121); onboarding art | a mint scarf, a blue beanie, a coral bow tie, lavender headphones, a green satchel, a teal bandana |
| `bug-triager.webp` | in place | Bug Triager 🐞 | a magnifier held over a tiny felt ladybug, a little first-aid cross patch on the bee |
| `code-reviewer.webp` | in place | Code Reviewer 🔍 | round reading glasses and a big felt magnifying glass, a small checklist card |
| `implementer.webp` | in place | Implementer 🛠️ | a yellow felt hard hat and a plush wrench / screwdriver |
| `product-discovery.webp` | in place | Product Discovery 🧭 | an explorer hat and a felt compass, a tiny rolled map |
| `qa-tester.webp` | in place | QA Tester 🧪 | lab goggles on the forehead and a felt test tube with a glowing drop |
| `team-digest.webp` | in place | team digest agent (`team-digest`) ☀️ | a newsboy cap and a small felt newspaper / scroll, a morning sun badge |
| `tech-planner.webp` | in place | Tech Planner 🗺️ | a blueprint roll under the arm and a pencil behind an antenna |
| `hive5-guide.webp` | in place | Hive5 Guide (`hive5-guide`, by slug) | a felt lantern and a guide sash |

## Art brief (every file)

- Plush felt bee character in the style of an animated feature film, exactly the same look as `public/splash/bee.webp`
  (soft wool felt, visible stitched seams, honey-yellow and chocolate stripes, rosy cheeks, pom-pom antennae,
  **no wings**: the app draws them so they can move).
- One prop matching the role (table above), made of the same felt/fabric materials, held or worn; never text or logos.
- Three-quarter view, bee facing right, whole character in frame, face in the upper-right third
  (avatars crop slightly, the face must stay visible at 20–28 px).
- Generated with Codex image generation on a flat #00FF00 background, keyed out with a soft matte and green despill.
- Transparent background, no ground shadow (the UI draws the tile and the shadow).
- 512×512 px, WebP with alpha, ideally under 40 KB (`cwebp -q 82 -alpha_q 90`).
- Readable in light and dark mode (tiles are warm honey in light, dark brown in dark mode).
