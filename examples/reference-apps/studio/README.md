# Design canvas and slides

English | [Tiếng Việt](README.vi.md)

A ClarkCant package with two editors. Both keep their versions as files on your own node, work with no network access
and ask for no permission. Both are
shown in the app's language, Vietnamese or English, and change with it.

- **Design canvas.** Pages of frames (phone screens, logos, posters) made of rectangles, ellipses, text and buttons,
  variants of a frame, pinned comments, a properties panel, presenting, and export of a frame or a page to PNG or
  SVG. The SVG names its font rather than carrying it.
- **Slides.** A deck with title, bullet and quote layouts, speaker notes, a dark or light theme, presenting, and export
  to PDF, PNG and Markdown.

Ask Clark to design a canvas or to make slides about something, or edit by hand with the keyboard, pointer or touch.

It ships with ClarkCant: a node installs it by itself when it first starts.

How it is built: [widget development §24.5](../../../docs/widget-development.md#245-studio).

```sh
clark widget test examples/reference-apps/studio
```
