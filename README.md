# LME Studio

[![CI](https://github.com/KB-38/lme-studio/actions/workflows/ci.yml/badge.svg)](https://github.com/KB-38/lme-studio/actions/workflows/ci.yml)
[![Python 3.11+](https://img.shields.io/badge/Python-3.11%2B-3776AB?logo=python&logoColor=white)](#快速开始)
[![License: MIT](https://img.shields.io/badge/License-MIT-2d6a4f.svg)](LICENSE)

> 面向 [LME](https://github.com/Minglab-BUCT/LME) `Substituent` 流程的本地可视化取代基工作台：<br>
> **在三维结构上选位点、挑取代基、预览组合、导出工作流，并在本机运行 LME 查看结果。**

LME 的工作流很强大，但手动编写 `IdMap` / `GroupMap`、逐个核对原子编号、维护 `.lme`
库和输出目录并不直观。LME Studio 把这些步骤集中到一个离线优先的浏览器界面里：
分子和项目文件只在本机处理，**无需把结构上传到任何云服务**。

![LME Studio 工作台](docs/screenshots/workbench.png)

## 目录

- [为什么是 LME Studio](#为什么是-lme-studio)
- [功能](#功能)
- [快速开始](#快速开始)
- [使用流程](#使用流程)
- [LME 工作流导出](#lme-工作流导出)
- [运行中心与结果](#运行中心与结果)
- [命令行](#命令行)
- [架构](#架构)
- [开发与测试](#开发与测试)
- [隐私与安全](#隐私与安全)
- [已知边界](#已知边界)
- [参与贡献与许可](#参与贡献与许可)

## 为什么是 LME Studio

核心设计目标是把「选哪一根键被什么取代基替换」变成可以直接在分子上完成的操作，同时让每一步
都**看得见、查得到、可复现**：

- **可视化**：3Dmol.js 在本地渲染分子，支持拖拽旋转、滚轮缩放和点击原子。
- **可检查**：位点、离去原子、所选取代基、组合目录和最终 YAML 都能展开查看。
- **可复现**：每次导出的 zip 内含源分子、工作流、所用 `.lme` 文件、`manifest.json`
  和运行说明，不依赖浏览器里的隐藏状态。
- **本地优先**：只有一个监听 `127.0.0.1` 的轻量 HTTP 服务，不调用外部 API，
  3D 渲染库已随包内置。

## 功能

### 分子与位点

- 启动即载入对乙酰氨基酚示例（C8H9NO2，20 个原子）。
- 上传 `.xyz`、`.lme`、`.json`、`.yaml` / `.yml` 分子文件，或直接拖入窗口。
- XYZ 文件根据共价半径推断单键；LME 文件读取其原生键矩阵。
- 点击 3D 视图中的原子，或使用中心原子 / 离去原子选择框，定义最多多个独立取代位点。
- 校验索引范围、化学键连通性、重复中心/离去原子以及跨位点原子重叠。

### 取代基库与预览

- 内置 **29** 个常见取代基（烷基、芳基、卤素、含氧、含氮、含氟及其他），带中文名、
  分子式、说明和分类。
- 搜索、分类筛选，一键为当前位点勾选 / 取消取代基。
- 导入行内 LME 取代基文件；本会话内可追加自定义库项。
- 即时显示 LME 风格的取代预览（保持三维视图可旋转），以及所有取代基组合的目录和数量。
- 组合目录可点击切换，查看每个可达组合的近似三维结构。

### 工作流与运行中心

- 一键查看生成的 `workflow.inp.yaml`，复制或下载它。
- 下载可移交的项目 zip；`manifest.json` 记录每个位点、中心/离去原子索引和所选的每个取代基。
- 自动检测系统中的 `lmers` / `lmers.exe`，也能手动填写路径并由后端检查。
- 运行 LME 时使用隔离的临时目录，实时显示状态、退出码和日志。
- 支持取消运行；任务结束后可下载压缩包，并逐个预览 `output/**/structure.xyz` 的三维结果。

### 界面与可访问性

- 中文界面、三栏工作台、响应式窄屏布局和键盘焦点样式。
- `/` 聚焦搜索框；`Ctrl/Cmd + S` 下载工作流 zip；`Esc` 关闭对话框、抽屉或位点编辑器。
- 3D 渲染完全使用本地静态资源；界面不引入远程字体、分析脚本或跟踪像素。

## 快速开始

### 环境要求

- Python **3.11+**
- [PyYAML](https://pyyaml.org/) 6.0+（`pip install -e .` 自动安装）
- 可选：来自 [Minglab-BUCT/LME](https://github.com/Minglab-BUCT/LME) 的 `lmers` / `lmers.exe`。
  只做预览和导出工作流时不需要它；要实际运行 LME 时才需要。

Node.js 不是运行依赖，仅用于开发时的 JavaScript 语法检查。

### 安装与启动

```bash
git clone https://github.com/KB-38/lme-studio.git
cd lme-studio

python -m venv .venv
# Windows PowerShell:
.\.venv\Scripts\Activate.ps1
# macOS / Linux:
source .venv/bin/activate

python -m pip install -e .
lme-studio
```

默认会打开 <http://127.0.0.1:8765/>；端口被占用时会顺延尝试后续端口。终端同时显示
实际 URL 与检测到的 LME 路径。也可以不安装、直接运行：

```bash
python -m lme_studio
```

指定 LME 可执行文件、非默认端口或禁止自动打开浏览器：

```bash
lme-studio --lmers "C:\Tools\LME\lmers.exe" --port 8770 --no-browser
```

## 使用流程

1. **载入分子**：默认示例已就绪；也可以点击「上传分子」或把文件拖入窗口。载入会重置位点与组合。
2. **定义取代位点**：在 3D 视图点两个相邻原子，或添加位点后在弹窗里选择中心原子和离去原子。
   中心原子保留；离去原子会被取代基的连接原子替换。标签中的 `C7 → O8` 是 **0 起始索引**
   的原子编号，与 LME 工作流一致。
3. **选择取代基**：在左侧选中位点，从右侧库中为它勾选一个或多个取代基。至少为每个位点选一个。
4. **检查组合**：底部组合目录是各位点取代基的笛卡尔积。点击卡片查看近似三维预览。
5. **导出或运行**：点击「下载工作流」得到项目 zip；查看 YAML 便于审查。
6. **运行 LME**：打开「运行中心」→ 检查/指定 `lmers` 路径 → 开始运行。可查看日志、取消任务，
   完成后预览每个结构并下载结果 zip。

### 输入格式

| 类型 | 说明 |
| --- | --- |
| `.xyz` | 第一行原子数，第二行标题，其后为 `元素 x y z`；键由原子距离推断 |
| `.lme` / `.json` / `.yaml` / `.yml` 分子 | 含 `atoms`（元素/原子序数与 `position` 或 `x/y/z`）及可选 `bonds` |
| 取代基 LME | 与 LME 格式一致：**第 0 个原子为虚拟原子，1 号原子为连接原子**，二者必须成键 |
| 客户端自定义库项 | 由界面在导入时生成标准 `Substituent.to_dict()` 数据结构 |

> 请不要用 LME Studio 的分子读取器替代对 LME 原始输入格式的核验；复杂分子或特殊成键应
> 检查导出结果，并以 `lmers` 的实际输出为准。

## LME 工作流导出

导出的 zip 可直接解压后用 LME 运行：

```bash
unzip lme-project.zip -d lme-project
cd lme-project
lmers -i workflow.inp.yaml
```

zip 内包含：

```text
workflow.inp.yaml    # 可直接运行的 LME 工作流
molecule.xyz         # 起始分子（零起始原子索引）
substituents/*.lme   # 仅包含本次实际用到的取代基
manifest.json        # 生成时间、位点、原子索引、取代基及组合数
README.txt           # 项目文件夹自带的最小运行说明
```

工作流按位点串行追加 `Substituent` 步骤：

```yaml
base: molecule.xyz
steps:
  - name: define_sites
    run:
      with: AppendLayers
      layers:
        - {type: IdMap, site1_center: 6, site1_replace: 16}
        - {type: GroupMap, groups: [[site1_group, [site1_center, site1_replace]]]}
  - name: substitute_site_1
    run:
      with: Substituent
      address: {site1_group: [site1_center, site1_replace]}
      file_pattern: [./substituents/fluoro.lme, ./substituents/methyl.lme]
  - name: export_xyz_structures
    run:
      with: Calculation
      working_directory: output
      pre_format: {format: xyz, openbabel: false}
      pre_filename: structure.xyz
```

要点：

- 默认 `exportStructures` 为 `true`，因此自动追加 `Calculation` 步骤。
- 每个位点的取代基互不共享，LME 会得到各位点取代基的**笛卡尔积**。例如两个位点各选 2 个
  取代基会得到 4 个组合。
- 多个位点的步骤引用同一份原始 `molecule.xyz` 的零起始索引；界面与后端阻止中心/离去原子
  重用和跨位点重叠。
- 默认安全上限为 **10,000** 个组合，超过会要求减少位点或取代基。
- 预览是 LME 取代几何规则的轻量镜像（对齐、替换连接原子、复制取代基其余原子和键），用于交互
  辅助；是否保留所有构象、能量最小化等以 LME 的正式运行结果为准。

## 运行中心与结果

点击顶栏的「运行 LME」或在进入运行中心后点击开始。后端执行：

```text
lmers -i workflow.inp.yaml
```

运行在专用临时目录中，工作目录包含与导出 zip 相同的项目文件。任务状态通过本机 HTTP API
轮询更新：

- **运行中**：显示实时日志行和开始时间；可以取消（Windows 上终止子进程，返回状态 `cancelled`）。
- **已成功**：结束后后端先扫描 `output/**/structure.xyz`，再发布终态，避免预览列表为空；
  可点击结果卡片查看三维结构，或下载 `<slug>-lme-results.zip`。
- **失败**：显示退出码、错误和日志；失败/取消的任务也能下载结果压缩包排查。
- 任务列表保存在当前服务器进程内；重启服务后旧的运行中心记录不会恢复，但已经下载的结果 zip
  与手动导出的项目目录不受影响。

运行中心截图：

![LME Studio 运行中心](docs/screenshots/run-center.png)

## 命令行

```text
usage: lme-studio [--lmers PATH] [--host HOST] [--port PORT]
                  [--no-browser] [--quiet] [--version]
```

| 选项 | 默认 | 作用 |
| --- | --- | --- |
| `--lmers PATH` | 自动检测 | 指定 `lmers` / `lmers.exe` 路径；也会在运行中心内检查 |
| `--host HOST` | `127.0.0.1` | 监听地址；除非你明确需要局域网访问，否则建议保持本机回环地址 |
| `--port PORT` | `8765` | 首选端口；占用时顺延尝试最多 10 个后续端口（`0` 由系统分配） |
| `--no-browser` | 关闭 | 启动后不自动打开浏览器 |
| `--quiet` | 关闭 | 不输出逐请求日志 |
| `--version` | — | 打印版本并退出 |

## 架构

```text
lme_studio/
├── app.py          # 本地 HTTP 服务、JSON API、静态资源与命令行入口
├── models.py       # 原子/键/分子/取代基数据模型与 XYZ、LME 解析器
├── chemistry.py    # 位点校验、取代几何预览、多位点步骤合成
├── workflow.py     # 项目校验、YAML 工作流、manifest、项目 zip 生成
├── runner.py       # lmers 检测、作业生命周期、日志、取消和输出收集
├── library.py      # 内置取代基元数据、库加载、客户端自定义库项处理
├── data/           # 29 个内置 .lme 取代基与 library.json
├── examples/       # 对乙酰氨基酚示例 XYZ
└── static/
    ├── index.html  # 中文工作台页面
    ├── styles.css  # 设计变量、三栏布局、弹窗/抽屉、响应式规则
    ├── app.js      # 状态管理、3D 视图、预览、工作流、运行中心交互
    └── vendor/3Dmol-min.js  # 本地内置 3Dmol.js 3.0.0
```

### HTTP API 一览

所有 JSON API 位于同一本地服务器，响应为 UTF-8 JSON 或文件下载：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/health` | 服务版本与 LME runner 检测状态 |
| `GET` | `/api/library` | 内置取代基列表和分类标签 |
| `GET` | `/api/example` | 示例 XYZ 文件内容 |
| `POST` | `/api/molecule/parse` | 解析上传的分子文本 |
| `POST` | `/api/substituent/parse` | 解析上传的取代基文本 |
| `POST` | `/api/preview` | 按步骤生成取代预览 |
| `POST` | `/api/workflow` | 校验项目并返回 YAML、manifest、slug 与组合数 |
| `POST` | `/api/export` | 下载导出的项目 zip |
| `POST` | `/api/runner/check` | 检查手动指定的 LME 路径 |
| `POST` | `/api/jobs` | 后台创建并启动作业（201） |
| `GET` | `/api/jobs/<id>` | 当前任务状态 |
| `POST` | `/api/jobs/<id>/cancel` | 取消进行中的任务；无请求体也可 |
| `GET` | `/api/jobs/<id>/output?path=...` | 读取已生成的 `structure.xyz` 并返回三维结构 |
| `GET` | `/api/jobs/<id>/download` | 下载结果压缩包 |

静态资源 GET `/`、`/index.html`、`/favicon.svg`、`/static/*` 用于界面。API 使用统一错误格式
`{"ok": false, "error": "..."}`。

### 当前验证

- `pytest`：37 个后端单元/API 测试，覆盖分子解析、取代几何、预览合成、多位点校验、
  YAML/zip 导出、runner 作业成功/失败/取消、HTTP 路由与静态页面。
- `node --check lme_studio/static/app.js` 与 `python -m compileall -q lme_studio`。
- 开发机使用无头浏览器对示例加载、筛选、位点编辑、工作流下载、导出 zip、假 LME runner
  运行/取消、结果预览与窄屏布局完成了端到端冒烟验证；该浏览器脚本依赖本机浏览器与临时
  Node 包，未纳入仓库运行依赖。

更多界面截图见 [docs/screenshots](docs/screenshots/)。

<details>
<summary>展开更多截图</summary>

**工作流 YAML 预览**

![工作流预览](docs/screenshots/workflow.png)

**运行结果预览**

![运行结果三维预览](docs/screenshots/output-preview.png)

**窄屏布局**

![移动端布局](docs/screenshots/mobile.png)

</details>

## 开发与测试

```bash
python -m pip install -e ".[dev]"
python -m pytest -q
node --check lme_studio/static/app.js
python -m compileall -q lme_studio
```

CI 在 Ubuntu 与 Windows 上使用 Python 3.11 和 3.13 运行同一套测试。需要重新生成内置
取代基库或示例分子时（仅开发时）：

```bash
python -m pip install rdkit
python scripts/build_library.py
```

已生成的数据文件随包提交，因此普通使用者不需要 RDKit。

## 隐私与安全

- 默认只监听 `127.0.0.1`；浏览器只访问同源本地 API，**没有外部网络请求、遥测或云端上传**。
- 结构文件、自定义取代基、工作流与运行日志都留在当前机器和 `lme_studio` 服务进程管理的文件中。
- 前端渲染上传分子名/文本时做 HTML 转义；静态文件和结果文件路径使用 `resolve()` 后校验，
  防止目录穿越；zip 条目中的相对路径也做了清理。
- 该服务器没有登录、CSRF 令牌或 TLS，定位是**单用户本机工具**。不要把 `--host` 改为公网
  或不可信局域网地址；如需远程访问，请在前面加带认证的反向代理和 TLS。
- 取消任务通过终止子进程实现；此工具不提供化学安全评审、构象质量评估或实验决策保证。

## 已知边界

- 预览器不使用 RDKit/力场，不优化几何、不搜索构象、不计算电子结构性质或反应能；只做与
  LME `Substituent` 步骤一致的近似原子/键重排，并在三维视图中快速展示。
- XYZ 只有坐标；成键由共价半径推断，可能不适用于金属配合物、缺电子多中心键或非常规结构。
- 仅支持本地单用户工作流；没有项目持久化数据库，自定义取代基和位点保存在当前浏览器会话，
  导出 zip 才是可移交的产物。
- 任务运行目录位于系统临时目录；运行完成后不会自动删除，方便复现与下载。若需要长期保存，
  请下载结果 zip。
- 已在 Python 3.13 / Windows 上实测；CI 覆盖 Python 3.11–3.13、Linux 与 Windows。

## 参与贡献与许可

欢迎提交 issue 或 pull request；请先阅读 [CONTRIBUTING.md](CONTRIBUTING.md)。变更记录见
[CHANGELOG.md](CHANGELOG.md)。

本项目以 [MIT License](LICENSE) 发布。内置 3D 可视化使用 3Dmol.js 3.0.0（BSD-3-Clause），
其完整许可与上游通知见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

特别感谢 [Minglab-BUCT/LME](https://github.com/Minglab-BUCT/LME) 提供的取代基工作流引擎，以及
[3Dmol.js](https://github.com/3dmol/3Dmol.js) 提供的浏览器分子可视化能力。
