/**
 * READMEs in the shapes people really write, with the place a person would put pictures in each.
 *
 * `after` and `before` are the lines the new pictures stand between, their heading included. `folder` is where the
 * pictures go in a repository that holds the picture files its README names and nothing else.
 */
export interface ReadmeShape {
  name: string;
  readme: string;
  heading: string;
  after: string;
  before: string | undefined;
  folder: string;
}

const bot = "contributor";
const person = (name: string, id: number) =>
  `      <td align="center" valign="top" width="14.28%"><a href="https://github.com/${bot}${String(id)}"><img src="https://avatars.githubusercontent.com/u/${String(id)}?v=4?s=100" width="100px;" alt="${name}"/><br /><sub><b>${name}</b></sub></a><br /><a href="#design-${String(id)}" title="Design">🎨</a> <a href="https://github.com/acme/tool/commits?author=${bot}${String(id)}" title="Code">💻</a></td>`;

export const SHAPES: ReadmeShape[] = [
  {
    name: "a short library",
    readme: "# left-pad-fast\n\nPads a string on the left, without surprises.\n\n## Install\n\n```sh\nnpm install left-pad-fast\n```\n\n## Usage\n\n```js\nimport pad from \"left-pad-fast\";\npad(\"5\", 3, \"0\"); // 005\n```\n\n## License\n\nMIT\n",
    heading: "Screenshots", after: "Pads a string on the left, without surprises.", before: "## Install", folder: "docs/images/",
  },
  {
    name: "badges, a quote as a tagline and a table of contents",
    readme: "# Harbor\n\n[![CI](https://github.com/acme/harbor/actions/workflows/ci.yml/badge.svg)](https://github.com/acme/harbor/actions)\n[![npm](https://img.shields.io/npm/v/harbor.svg)](https://www.npmjs.com/package/harbor)\n\n> Tide tables for small ports.\n\n## Table of contents\n\n- [Install](#install)\n- [Usage](#usage)\n\n## Install\n\nRun `npx harbor`.\n\n## Usage\n\nOpen the page.\n",
    heading: "Screenshots", after: "> Tide tables for small ports.", before: "## Table of contents", folder: "docs/images/",
  },
  {
    name: "a centered logo and title in HTML with links under them",
    readme: "<p align=\"center\">\n  <a href=\"https://ferry.example\"><img src=\"./assets/logo.svg\" alt=\"Ferry\" width=\"160\"></a>\n</p>\n\n<h1 align=\"center\">Ferry</h1>\n\n<p align=\"center\">\n  <b>Move files between your own machines.</b><br>\n  <a href=\"https://ferry.example/docs\">Docs</a> • <a href=\"https://ferry.example/blog\">Blog</a>\n</p>\n\n## Quick start\n\n```sh\ncurl -fsSL https://ferry.example/install.sh | sh\n```\n\n## Features\n\n- Fast\n- Quiet\n",
    heading: "Screenshots", after: "</p>", before: "## Quick start", folder: "assets/",
  },
  {
    name: "a feature list in an HTML table",
    readme: "# Lantern\n\nA dashboard for home sensors.\n\n## Features\n\n<table>\n  <thead>\n    <tr><th>Feature</th><th>Free</th><th>Pro</th></tr>\n  </thead>\n  <tbody>\n    <tr>\n      <td>Charts</td>\n      <td align=\"center\">✅</td>\n      <td align=\"center\">✅</td>\n    </tr>\n    <tr>\n      <td><code>lantern export --format=csv</code></td>\n      <td align=\"center\">—</td>\n      <td align=\"center\">✅</td>\n    </tr>\n  </tbody>\n</table>\n\n## Install\n\nUse the image.\n",
    heading: "Screenshots", after: "A dashboard for home sensors.", before: "## Features", folder: "docs/images/",
  },
  {
    name: "a table of badges directly under a sentence, before any section",
    readme: "# Orbit\n\nBuild status of every branch:\n<table>\n<tr><td><b>main</b></td><td><img src=\"https://ci.example/main.svg\" alt=\"main\"></td></tr>\n<tr><td><b>next</b></td><td><img src=\"https://ci.example/next.svg\" alt=\"next\"></td></tr>\n</table>\n\n## Setup\n\nClone it.\n",
    heading: "Screenshots", after: "</table>", before: "## Setup", folder: "docs/images/",
  },
  {
    name: "contributors in the table a bot keeps, between its notes",
    readme: `# Tool\n\nFormats tables.\n\n## Contributors\n\n<!-- ALL-CONTRIBUTORS-LIST:START - Do not remove or modify this section -->\n<!-- prettier-ignore-start -->\n<!-- markdownlint-disable -->\n<table>\n  <tbody>\n    <tr>\n${person("An", 11)}\n${person("Bình > Co", 12)}\n    </tr>\n  </tbody>\n</table>\n\n<!-- markdownlint-restore -->\n<!-- prettier-ignore-end -->\n\n<!-- ALL-CONTRIBUTORS-LIST:END -->\n\n## License\n\nMIT\n`,
    heading: "Screenshots", after: "Formats tables.", before: "## Contributors", folder: "docs/images/",
  },
  {
    name: "table cells with Markdown and code of their own",
    readme: "# Glue\n\nJoins small tools.\n\n## Before and after\n\n<table>\n<tr>\n<th>Before</th>\n<th>After</th>\n</tr>\n<tr>\n<td>\n\n```js\nconst table = \"<b>none</b>\";\n```\n\n</td>\n<td>\n\n## Not a section\n\n- one\n- two\n\n</td>\n</tr>\n</table>\n\n## Install\n\nCopy it.\n",
    heading: "Screenshots", after: "Joins small tools.", before: "## Before and after", folder: "docs/images/",
  },
  {
    name: "a gallery in an HTML table",
    readme: "# Kite\n\nPlan a trip.\n\n## Screenshots\n\n<table>\n  <tr>\n    <td><img src=\"docs/screens/map.png\" width=\"400\" alt=\"Map\"></td>\n    <td><img src=\"docs/screens/list.png\" width=\"400\" alt=\"List\"></td>\n  </tr>\n</table>\n\n## Install\n\nGet it from the store.\n",
    heading: "Screenshots", after: "</table>", before: "## Install", folder: "docs/screens/",
  },
  {
    name: "a gallery in a Markdown table with a sentence after it",
    readme: "# Reef\n\nDive logs.\n\n## 📸 Screenshots\n\n| Log | Map |\n| --- | --- |\n| ![Log](docs/images/log.png) | ![Map](docs/images/map.png) |\n\nMore on the website.\n\n## Usage\n\nOpen it.\n",
    heading: "📸 Screenshots", after: "More on the website.", before: "## Usage", folder: "docs/images/",
  },
  {
    name: "a gallery with captions, one level down",
    readme: "# Quill\n\nA writing app.\n\n## About\n\n### Preview\n\n![Editor](images/editor.png)\n*The editor*\n\n![Export](images/export.png)\n*Export*\n\n### Status\n\nBeta.\n\n## Install\n\nDownload it.\n",
    heading: "Preview", after: "*Export*", before: "### Status", folder: "images/",
  },
  {
    name: "a demo and a preview, neither of them the place for screenshots",
    readme: "# Pair\n\nTwo views of one tool.\n\n## Demo\n\n![Run](images/run.png)\n\n## Preview\n\nSee the site.\n\n## Install\n\nRun it.\n",
    heading: "Screenshots", after: "Two views of one tool.", before: "## Demo", folder: "images/",
  },
  {
    name: "a demo and a preview beside a section for screenshots",
    readme: "# Trio\n\nThree sections.\n\n## Demo\n\nA link.\n\n## Preview\n\nSoon.\n\n## Screenshots\n\n![Run](images/run.png)\n\n## Install\n\nRun it.\n",
    heading: "Screenshots", after: "![Run](images/run.png)", before: "## Install", folder: "images/",
  },
  {
    name: "an empty place for pictures",
    readme: "# Moss\n\nPlant care.\n\n## Demo\n\n> Coming soon.\n\n---\n\n## Install\n\nRun it.\n",
    heading: "Demo", after: "> Coming soon.", before: "---", folder: "docs/images/",
  },
  {
    name: "Vietnamese prose with accents and no pictures",
    readme: "# Sổ chi tiêu\n\nỨng dụng ghi chép thu chi hằng ngày, chạy ngay trên điện thoại và không cần mạng.\n\n## Tính năng\n\n- Ghi nhanh một khoản chi\n- Báo cáo theo tháng\n\n## Cài đặt\n\n```bash\npnpm install\npnpm dev\n```\n\n## Giấy phép\n\nMIT\n",
    heading: "Ảnh chụp màn hình", after: "Ứng dụng ghi chép thu chi hằng ngày, chạy ngay trên điện thoại và không cần mạng.", before: "## Tính năng", folder: "docs/images/",
  },
  {
    name: "Vietnamese prose full of English terms",
    readme: "# Gateway CLI\n\nBộ công cụ dòng lệnh để deploy service lên cluster, hỗ trợ rollback và canary release.\n\n## Quick start\n\n1. Cài Docker Desktop và kubectl.\n2. Chạy `gateway init` để tạo file config.\n3. Mở dashboard tại http://localhost:8080.\n\n## Configuration\n\nXem file `gateway.yaml` trong repo.\n",
    heading: "Ảnh chụp màn hình", after: "Bộ công cụ dòng lệnh để deploy service lên cluster, hỗ trợ rollback và canary release.", before: "## Quick start", folder: "docs/images/",
  },
  {
    name: "a Vietnamese gallery under a name of its own",
    readme: "# Chợ quê\n\nTrang bán nông sản cho hợp tác xã.\n\n## Hình ảnh\n\n![Trang chủ](public/img/home.png)\n\n## Chạy thử\n\nMở trình duyệt.\n",
    heading: "Hình ảnh", after: "![Trang chủ](public/img/home.png)", before: "## Chạy thử", folder: "public/img/",
  },
  {
    name: "English with one Vietnamese name and a link to the translation",
    readme: "# Phở Finder\n\n[Tiếng Việt](README.vi.md)\n\nFinds a good bowl of phở near Hoàn Kiếm lake, open late and close to you.\n\n## Usage\n\nAllow the location and look at the map.\n",
    heading: "Screenshots", after: "Finds a good bowl of phở near Hoàn Kiếm lake, open late and close to you.", before: "## Usage", folder: "docs/images/",
  },
  {
    name: "French prose, whose accents are not Vietnamese ones",
    readme: "# Boussole\n\nUn outil libre pour préparer des itinéraires à vélo, même hors connexion.\n\n## Démarrage\n\nTéléchargez l'exécutable, puis créez un répertoire dédié à vos données.\n",
    heading: "Screenshots", after: "Un outil libre pour préparer des itinéraires à vélo, même hors connexion.", before: "## Démarrage", folder: "docs/images/",
  },
  {
    name: "Chinese prose",
    readme: "# 灯塔\n\n一个简单的监控面板。\n\n## 安装\n\n```sh\ndocker compose up\n```\n",
    heading: "Screenshots", after: "一个简单的监控面板。", before: "## 安装", folder: "docs/images/",
  },
  {
    name: "underlined headings",
    readme: "Anchor\n======\n\nKeeps a process running.\n\nInstall\n-------\n\n    make install\n\nLicense\n-------\n\nISC\n",
    heading: "Screenshots", after: "Keeps a process running.", before: "Install", folder: "docs/images/",
  },
  {
    name: "an underlined gallery",
    readme: "Sail\n====\n\nWeather for sailors.\n\nScreenshots\n-----------\n\n![Wind](screenshots/wind.png)\n\nBuild\n-----\n\nmake\n",
    heading: "Screenshots", after: "![Wind](screenshots/wind.png)", before: "Build", folder: "screenshots/",
  },
  {
    name: "every section at the first level",
    readme: "# Dune\n\nA static site generator.\n\n# Install\n\nbrew install dune\n\n# Usage\n\ndune build\n",
    heading: "Screenshots", after: "A static site generator.", before: "# Install", folder: "docs/images/",
  },
  {
    name: "small headings only",
    readme: "# Pebble\n\nA todo list.\n\n### Install\n\nnpm i\n\n### Run\n\nnpm start\n",
    heading: "Screenshots", after: "A todo list.", before: "### Install", folder: "docs/images/",
  },
  {
    name: "an introduction that is a section",
    readme: "# Prism\n\n![Build](https://img.shields.io/badge/build-passing-green.svg)\n\n## About the project\n\nPrism turns log lines into charts.\n\n## Getting started\n\nInstall it first.\n",
    heading: "Screenshots", after: "Prism turns log lines into charts.", before: "## Getting started", folder: "docs/images/",
  },
  {
    name: "nothing but a title and a sentence, without a final newline",
    readme: "# Note\n\nOne page, one note.",
    heading: "Screenshots", after: "One page, one note.", before: undefined, folder: "docs/images/",
  },
  {
    name: "an empty file",
    readme: "",
    heading: "Screenshots", after: "", before: undefined, folder: "docs/images/",
  },
  {
    name: "sentences without any heading",
    readme: "Scripts I use at home.\n\nRun `./setup.sh` first, then `./sync.sh`.\n\n[MIT](LICENSE)\n",
    heading: "Screenshots", after: "[MIT](LICENSE)", before: undefined, folder: "docs/images/",
  },
  {
    name: "Windows line endings, a byte order mark, tabs and unusual letters",
    readme: "\uFEFF# Ti\u0302m đường\r\n\r\nỨng dụng chỉ đường cho xe buýt 🚌\u200d, dùng được khi mất mạng.  \r\n\r\n## Bắt đầu\r\n\r\n1.\tCài đặt\r\n\r\n\tmake build\r\n\r\n2.\tChạy\u00a0thử\r\n",
    heading: "Ảnh chụp màn hình", after: "Ứng dụng chỉ đường cho xe buýt 🚌\u200d, dùng được khi mất mạng.", before: "## Bắt đầu", folder: "docs/images/",
  },
  {
    name: "settings of a site generator and a centered box of Markdown",
    readme: "---\ntitle: Vane\nlayout: home\n---\n\n<div align=\"center\">\n\n# Vane\n\nWind for your terminal.\n\n[![Crates](https://img.shields.io/crates/v/vane)](https://crates.io/crates/vane)\n\n</div>\n\n## Usage\n\n`vane north`\n",
    heading: "Screenshots", after: "</div>", before: "## Usage", folder: "docs/images/",
  },
  {
    name: "old screenshots folded away and an anchor above the first section",
    readme: "# Cove\n\nShared shopping lists.\n\n<details>\n<summary>Old version</summary>\n\n## Screenshots\n\n![Old](art/old.png)\n\n</details>\n\n<a name=\"install\"></a>\n## Install\n\nAsk a friend.\n",
    heading: "Screenshots", after: "</details>", before: "<a name=\"install\"></a>", folder: "art/",
  },
  {
    name: "pictures of the logo and the diagram in different folders",
    readme: "# Relay\n\n<img src=\"media/logo.png\" width=\"90\" alt=\"Relay\">\n\nPasses messages on.\n\n## How it works\n\n![Flow](docs/img/flow.png)\n\n![Queue](docs/img/queue.png)\n\n## Install\n\nRun it.\n",
    heading: "Screenshots", after: "Passes messages on.", before: "## How it works", folder: "docs/img/",
  },
  {
    name: "a sponsor table and a note at the end of a long page",
    readme: "# Fern\n\nA build cache.\n\n## Sponsors\n\n<div align=\"center\">\n  <table>\n    <tr>\n      <td><a href=\"https://one.example\"><img src=\"https://one.example/logo.svg\" width=\"120\"></a></td>\n\n      <td><a href=\"https://two.example\"><img src=\"https://two.example/logo.svg\" width=\"120\"></a></td>\n    </tr>\n  </table>\n</div>\n\n## Notes[^1]\n\nSee below.\n\n[^1]: A note.\n",
    heading: "Screenshots", after: "A build cache.", before: "## Sponsors", folder: "docs/images/",
  },
  {
    name: "examples of a gallery inside code",
    readme: "# md-gallery\n\nGenerates picture sections.\n\n## Example\n\n````markdown\n## Screenshots\n\n![Home](docs/home.png)\n````\n\n~~~html\n<table>\n~~~\n\n## Install\n\nnpm i md-gallery\n",
    heading: "Screenshots", after: "Generates picture sections.", before: "## Example", folder: "docs/images/",
  },
  {
    name: "two sections of the same name",
    readme: "# Twin\n\nTwo tools in one.\n\n## Demo\n\n![A](demo/a.png)\n\n## Demo\n\nThe second tool has no pictures yet.\n\n## License\n\nMIT\n",
    heading: "Demo", after: "![A](demo/a.png)", before: "## Demo", folder: "demo/",
  },
];

/** READMEs in which nothing is written, because where a block ends or what it hides is not certain. */
export const REFUSED: Record<string, string> = {
  "a table that is never closed": "# A\n\nText.\n\n<table>\n<tr><td>One</td></tr>\n\n## Install\n\nRun.\n",
  "a table that ends in an example": "# A\n\n<table>\n<tr><td>\n\n```html\n</table>\n```\n\n</td></tr>\n\n## Install\n",
  "a table with a script": "# A\n\n<table>\n<tr><td><script>document.write('</table>')</script></td></tr>\n</table>\n\n## Install\n",
  "a heading glued to the end of a table": "# A\n\n<table>\n<tr><td>One</td></tr>\n</table>\n## Install\n\nRun.\n",
  "a code example that is never closed": "# A\n\n```sh\nmake\n\n## Install\n",
  "a box hidden with a style": "# A\n\n<div align=\"center\" style=\"display:none\">\n\n## Install\n\n</div>\n",
  "a note that is never closed": "# A\n\n<!--\nold\n\n## Install\n",
};
