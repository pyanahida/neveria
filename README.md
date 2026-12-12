# Neveria

A rhythm game. Pure static assets, ES Modules, no build step.

## Structure

```
index.html          entry page
style.css           styles
js/                 ES modules (device, chart, zip, audio, score, render, main)
chart/              song packages (table.json + *.zip)
```

`chart/table.json` maps a display name to a package name (without the `.zip` suffix). Each package contains `chart.txt` (Chart), `diff.txt` (Difficulty) and `music.txt` (Music file name).

The file name in music.txt is located under the chart directory (**NOT UNDER THE ZIP**) and does not have a .mp3 suffix, indicating that this mp3 file is used.

Detail structure:

```
chart/
    table.json: Define `foo: bar`s
    bar.zip/
        music.txt // include string baz
        chart.txt // Chart
        diff.txt // Difficulty
    baz.mp3 // Use this mp3
```

## Chart syntax

One entry per line. The first line must be `offset(x)`.

| Syntax | Meaning |
|---|---|
| `offset(x)` | ms the chart runs ahead of the music (may be negative) |
| `bpm(x)` / `exbpm(beat, new_bpm)` | set BPM via `bpm`; BPM may change mid-song at `beat` via `exbpm` |
| `tap(rail, beat)` | hit once on `rail` at `beat` |
| `hold(rail, start, end)` | keep holding from `start` to `end` |
| `block(rail, start, end)` | yellow bar; tapping this lane auto-breaks combo |
| `addr(beat, num)` or `addl(beat, num)` | append `num` lanes on the right or left at `beat`; ids continue automatically |

beat: One beat is equivalent to one quarter note. For example, the rhythm sequence of two bars is as follows:

\(\text{X -}\)

## Judgement and scoring

Windows by absolute time error: 0–25 ms perfect, 25–70 ms good, 70 ms+ miss.

- A hold must be held to its end. Releasing early, or never releasing at the end, is a miss. Its result is the worse of the head and tail judgements, counted as one object.
- Tapping anywhere on a lane triggers that lane.
- Formula:
    - a = \(10^{7} \div \text{total objects}\);
    - b = \(\text{number of perfect} \times a + \text{number of good} \times a \times 0.8\);
    - c = \(\text{max combo} \div \text{total objects}\);
    - final score(display on screen) = \(\lfloor 0.9b + 10^{6}c\rfloor\).

## Play page

It only contains one `<svg>`, with a width of `100vw` and a height of `100vh`.

The top, bottom, left, and right edges of the screen are respectively `y=0vh`, `y=100vh`, `x=0vw`, and `x=100vw`.

The line judging the note is located at `y=95vh`, with color `#FFF`.

The background is `#000`.

The tap is rendered as a `#FFF` rectangle with a height of `4vh`, and its width fills the entire rail.

The hold is rendered as a `#FFF` rectangle with a auto-height controlled by the beat-length, and its width fills the entire rail.

The track boundary uses `#888`, and clicking anywhere on the track can make notes be judged.

The lower left corner of the text area for the song title is located at `(0vw, 100vh)`, and it extends to the right according to the actual length of the title.

The bottom right corner of the text area of the difficulty text is `(100vw, 100vh)`, extending leftward according to the actual length.

## Running

Hosted as a static site (e.g. GitHub Pages). ES Modules need `http(s)`;
opening `index.html` via `file://` will not work. Song charts are provided by
the author only.

Except for the files under `/chart`, which were written by pyanahida, all other files in this repository were written by Tencent Yuanbao, with the design idea derived from pyanahida
