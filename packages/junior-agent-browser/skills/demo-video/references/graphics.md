# Plan Beats And Draw Graphics

Use this reference to plan a video before paid speech, and to draw diagrams, charts, and moving text. The numbers are starting points. The requester's notes win.

## Beats Table

Write the table before you write a component or ask for speech. One row per beat:

| Scene | Spoken line                                | On screen                            | Move      | Lands on      |
| ----- | ------------------------------------------ | ------------------------------------ | --------- | ------------- |
| 02    | "CI fails at two in the morning."          | A red check on a PR card             | Pop       | "fails"       |
| 02    | "The agent that opened the PR picks it up" | A line from the check to the agent   | Draw on   | "picks it up" |
| 03    | "Three ways to handle it."                 | Three cards, one for each approach   | Rise      | "three"       |
| 03    | "Only one of them needs you."              | The third card; the others step back | Spotlight | "one of them" |

- Each beat shows one thing. A graphic shows what the words do not: the relationship, the evidence, the example. It does not repeat the caption.
- Take every name, number, and cost from a source you can point to. Leave out a figure that nobody can source; do not draw a lookalike number.
- When the video compares approaches, give each one the same treatment. Do not make the alternatives look worse than they are.
- Read the table aloud against the script. Fix the story here; a changed line after speech costs a new clip and a re-render.

## Tokens

Put the look in one `src/tokens.ts`: four to six colors, one or two typefaces, the text sizes, the easings, and the durations. Every component uses only these, so one change restyles the whole video. Take them from the brand or the product, not from a new idea per scene.

```ts
import { Easing } from "remotion";

export const EASE = {
  arrive: Easing.bezier(0.16, 1, 0.3, 1), // slows into place
  leave: Easing.bezier(0.7, 0, 0.84, 0), // speeds away
  across: Easing.bezier(0.76, 0, 0.24, 1), // moves within the frame
  pop: Easing.bezier(0.34, 1.56, 0.64, 1), // small overshoot, small things only
};
```

Pick the curve by what the thing does. One curve at one length on everything makes a video look generated.

## Timing

At 30 fps:

- A move takes 9 to 18 frames (0.3 to 0.6 s). An exit takes about half its entrance, on `leave`.
- Items in a group follow each other by 2 to 4 frames.
- Start from scale 0.95 with opacity, not from 0.
- After it lands, it stays still while people read. No float, pulse, or drift on text. A presenter that moves while speaking is not text.
- One thing moves where the eye must be. A second move waits until the first lands.
- Several things that leave go together, or at most one frame apart.
- A special shot, such as a full-frame graphic or a large camera move, works two or three times in a video. After that it is a habit.
- The first and last scenes can carry bigger moves. The middle is calmer.

## Text On Screen

- Hold text for about 1 s plus 0.3 s a word, at least 2 s, counted from when it lands. Hold a number that is the point for about 3 s.
- A number that is the point stands alone: no label over it and no line under it. Say the label aloud, or make it the next beat.
- Use at least 28 px at 1080p. A title is 4 to 9% of the frame height.
- Keep text inside the middle 80% of the frame, and everything else inside 90%.

## Moves

Name the move in the beats table before you build it. Use two or three kinds of entrance in a scene, and the same move each time the same kind of element appears.

- **Rise:** up 20 to 30 px with opacity and scale from 0.95, `arrive`, 12 to 15 frames. The default, so never the only move in a video.
- **Grow:** a bar or progress line scales from its base (`transformOrigin` at the base), `arrive`, 15 to 24 frames, bars 2 to 3 frames apart. The value really starts at zero.
- **Draw on:** a line, arrow, underline, or outline draws along its path with `evolvePath(progress, d)` from `@remotion/paths` (same exact version as `remotion`), `across`, 12 to 24 frames by length. What it points to is already there, or arrives as the line reaches it.
- **Slide in:** a panel comes from the edge it sits against, its full width, `arrive`, 12 to 18 frames. Its text follows 3 frames later with a short Rise.
- **Wipe:** a headline is uncovered, the letters do not move. `clipPath` from `inset(0 100% 0 0)` to `inset(0 0 0 0)`, `across`, 15 to 21 frames, in reading direction.
- **Cascade:** a sentence arrives word by word on its word times, each word a 10 to 15 px Rise over 8 frames. Never letter by letter.
- **Count:** a number counts to its exact value with `fontVariantNumeric: "tabular-nums"` and a fixed width, `arrive`, 24 to 45 frames, in its real format (`$4.2M`, not `4200000`).
- **Pop:** a small icon, badge, dot, or check scales from 0.6 with `pop`, 6 to 9 frames. Only on things smaller than about 10% of the frame, never on text.
- **Push:** the old content leaves and the new content comes from the other edge in one motion, `across`, 15 to 21 frames. The direction matches the change: next in a list goes left, deeper into a topic goes up.
- **Hand-off:** one element becomes the next beat's element, such as a check that grows into a card. Interpolate its box from the start rectangle to the end rectangle, `across`, 15 to 21 frames, and bring the rest in 3 frames after it lands. At most one per scene.
- **Spotlight:** the others go to 35 to 45% opacity, the chosen one scales to 1.04, `across`, 9 frames, on the word that names it. Move the spotlight; do not add a second one.
- **Cut on:** no motion. The thing is there on its frame. Use it for a punchline and for the later items of a rhythm the viewer already knows.

## Review

Render stills at the first frame of each graphic, the middle of each move, the frame where everything has landed, and the last frame. Look at one still at full size: a grid hides soft text and a wrong font. Fix the three worst defects by frame number, then render again. After two to four rounds, if it still looks wrong, fix the beats or the tokens, not the animation.
