# EcoSwap

**Replace one-fifth of a bus battery, not all of it, and never lose track of a segment.**

Young InnoHack 2026 · Challenge 2: Old Bus Batteries, New Energy for Cities (MDU)

**Live demo:** https://patel23vraj.github.io/EcoSwap/ (runs in the browser, no install). If it shows a 404 page, the online demo isn't switched on yet; follow [Run it](#run-it) to start it on your own computer.

## The problem

When part of an electric bus battery wears out, operators usually replace the whole pack, even though most of its cells are still healthy. That costs money, takes the bus out of service and sends good cells to recycling. Battery health data mostly stays inside each bus, and removed batteries often sit in depots unwatched until they are ruined.

## What EcoSwap does

EcoSwap treats each battery pack on a bus as a separate segment and follows it through one loop:

| Step | What happens | Code |
| --- | --- | --- |
| **1. Monitor** | A data gateway on each bus sends one reading per segment (voltage, cell spread, current, temperature, charge, health, resistance, cycles). Every reading is validated; unknown segments and impossible values are rejected, not guessed. | `simulator.py`, `processing.py` |
| **2. Decide** | A segment is flagged when keeping it for the next 12 months costs more than a health-matched replacement. The weakest segment limits the whole pack, so its cost is the range the bus loses, plus energy wasted as heat. The app also forecasts how many segments to order each month. | `economics.py` |
| **3. Swap** | The replacement comes from a pool of tested used segments whose health matches the four staying in the bus. A certified technician isolates the segment from the app. The command only runs when every interlock passes (parked, neutral, brake, charger unplugged, no current, certified, on site, local network) and the contactors are confirmed open. The bus is locked out until the job is closed. The manual disconnect below 60 V is still required. | `matching.py`, `safety.py` |
| **4. Store** | Removed segments are brought to about 30% charge at the discharge station and kept at 30–50%, above freezing, disconnected and monitored. A segment is never charged below 0 °C. | `storage.py` |
| **5. Route** | The SecondCharge rules ask four questions in order: is there a health figure, do the figures agree, does it fit a destination, are the documents complete. Segments go to another bus, a second-life battery bank or recycling only when their evidence is complete; otherwise to Test or Ask. | `routing.py` |

Everything is logged to SQLite (readings and an audit trail of every isolation, swap, test and routing decision).

## Tested on the RENEW challenge records

The routing rules run on the six fictional used-battery records from the RENEW brief, next to a baseline that trusts the reported energy only:

| Result | Baseline | EcoSwap |
| --- | --- | --- |
| Matched despite missing or conflicting evidence | 2 | **0** |
| Records needing a lab test | n/a | 2 of 6 |

R-04 is reported at 3.2 kWh, but its own test report says 1.8 kWh. The baseline sends it to a tool library needing 2 kWh of backup power, where it would run out during a power cut. EcoSwap holds it for a re-test.

## Run it

Pick your computer and follow its steps from top to bottom. It takes about 5 minutes the first time.

**New to the terminal?** The terminal is a window where you type commands instead of clicking.

- Copy one grey box at a time, paste it into the terminal, and press **Enter**.
- Wait until the terminal is ready for typing again before pasting the next box. Some steps take a minute.
- Copy only what's inside the box. Text after a `#` is a note and is ignored.

- [On a Mac](#on-a-mac)
- [On Windows](#on-windows)

### Before you start (both)

You need three free programs. Skip any you already have.

| Program | Mac | Windows |
| --- | --- | --- |
| **Python 3.10 or newer** | [python.org/downloads](https://www.python.org/downloads/) | [python.org/downloads](https://www.python.org/downloads/): on the first install screen, tick **Add python.exe to PATH** |
| **Git** | Comes with Apple's developer tools: run `xcode-select --install` in Terminal | [git-scm.com/download/win](https://git-scm.com/download/win), click Next through the installer |
| **VS Code** (optional, but easiest) | [code.visualstudio.com](https://code.visualstudio.com/) | [code.visualstudio.com](https://code.visualstudio.com/) |

**Check they're installed.** Open a terminal (step 1 below) and run the two commands for your computer. Each should print a version number. If one says "not found", install that program first.

| Mac | Windows |
| --- | --- |
| `python3 --version` and `git --version` | `py --version` and `git --version` |

---

### On a Mac

**1. Open a terminal.** In VS Code, press **Control + backtick** (the backtick key is left of **1**), or go to **Terminal → New Terminal**. Without VS Code, press **Command + Space**, type **Terminal** and press **Enter**.

**2. Download the project to your Desktop.**

```bash
cd ~/Desktop
git clone https://github.com/patel23vraj/EcoSwap.git
cd EcoSwap
```

You now have an `EcoSwap` folder on your Desktop.

> Already downloaded it before? Skip this step. Run `cd ~/Desktop/EcoSwap` and then `git pull` to get the latest version.

**3. Set up Python for this project (first time only).** The last line downloads the libraries EcoSwap needs, so it takes about a minute.

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
```

The line in your terminal now starts with `(.venv)`. That means the project's own Python is switched on.

**4. Start EcoSwap.**

```bash
python -m ecoswap serve
```

When you see `Uvicorn running on http://127.0.0.1:8000`, it's working. Leave this terminal open.

**5. Open the dashboard.** Go to **http://127.0.0.1:8000** in your browser. The sidebar should say **Live API**.

**To stop it:** click the terminal and press **Control + C**.

**Next time**, open a terminal and run only:

```bash
cd ~/Desktop/EcoSwap
source .venv/bin/activate
python -m ecoswap serve
```

---

### On Windows

**1. Open a terminal.** In VS Code, press **Ctrl + backtick** (the backtick key is left of **1**, under **Esc**), or go to **Terminal → New Terminal**. It opens **PowerShell**. Without VS Code, search the Start menu for **PowerShell**.

**2. Download the project to your Desktop.**

```powershell
cd $HOME\Desktop
git clone https://github.com/patel23vraj/EcoSwap.git
cd EcoSwap
```

You now have an `EcoSwap` folder on your Desktop. If the first line gives an error, your Desktop is probably in OneDrive: use `cd $HOME\OneDrive\Desktop` instead, then run the other two lines.

> Already downloaded it before? Skip this step. Run `cd $HOME\Desktop\EcoSwap` and then `git pull` to get the latest version.

**3. Set up Python for this project (first time only).** The last line downloads the libraries EcoSwap needs, so it takes about a minute.

```powershell
py -m venv .venv
.venv\Scripts\Activate.ps1
pip install -r requirements.txt
```

The line in your terminal now starts with `(.venv)`. That means the project's own Python is switched on.

If `py` is "not recognized", use `python` instead of `py` in the first line.

If you see *"running scripts is disabled on this system"*, run this once, then run the `Activate.ps1` line again:

```powershell
Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
```

**4. Start EcoSwap.**

```powershell
python -m ecoswap serve
```

When you see `Uvicorn running on http://127.0.0.1:8000`, it's working. Leave this terminal open.

**5. Open the dashboard.** Go to **http://127.0.0.1:8000** in your browser. The sidebar should say **Live API**.

**To stop it:** click the terminal and press **Ctrl + C**.

**Next time**, open a terminal and run only:

```powershell
cd $HOME\Desktop\EcoSwap
.venv\Scripts\Activate.ps1
python -m ecoswap serve
```

---

### Other commands (Mac and Windows)

First go to the project folder and switch on its Python: on a Mac run `cd ~/Desktop/EcoSwap` then `source .venv/bin/activate`; on Windows run `cd $HOME\Desktop\EcoSwap` then `.venv\Scripts\Activate.ps1`. Then:

| Command | What it does |
| --- | --- |
| `python -m ecoswap serve` | Starts the dashboard at http://127.0.0.1:8000 (API docs at /docs) |
| `python -m ecoswap gateway` | In a **second** terminal: streams live bus readings into the running dashboard |
| `python -m ecoswap demo` | Runs the whole loop as text in the terminal, no browser needed |
| `python -m ecoswap renew` | Prints the RENEW challenge comparison |
| `python -m pytest` | Runs the 27 automated tests |
| `python tools/build_pages.py` | Rebuilds the online demo page after changing anything in `web/` |
| `git pull` | Downloads the team's latest changes |

### If something goes wrong

| You see | Mac fix | Windows fix |
| --- | --- | --- |
| `command not found: git` / `'git' is not recognized` | Run `xcode-select --install` | Install Git, then close and reopen VS Code |
| `command not found: python3` / `'py' is not recognized` | Install Python from python.org | Install Python and tick **Add python.exe to PATH** |
| `command not found: pip` | Run the `source .venv/bin/activate` line first | Run the `.venv\Scripts\Activate.ps1` line first |
| `externally-managed-environment` | Use the steps above (the `.venv` fixes it) | Not usually seen on Windows |
| `can't open file '.../install'` | You typed `python3 install`; use the commands above exactly | Same |
| `No module named ecoswap` | Run `cd ~/Desktop/EcoSwap` first | Run `cd $HOME\Desktop\EcoSwap` first |
| `address already in use` | Another copy is running: stop it, or use `python -m ecoswap serve --port 8001` | Same |

The dashboard works in two modes. Served by `python -m ecoswap serve`, it uses the Python API ("Live API"). Opened from GitHub Pages or as a file, it runs the same logic in the browser ("Browser demo"); `web/engine.js` mirrors the Python modules and uses the same seeded random generator, so both modes show the same fleet and the same decisions.

## Project layout

```
ecoswap/
  config.py       all assumptions in one place (pack price, route energy, thresholds)
  models.py       Reading, Segment, Decision
  simulator.py    fictional fleet of 100 buses and the bus data gateway
  processing.py   validate readings, update segment state, raise alarms
  economics.py    keep-vs-replace threshold, ordering forecast, saving per swap
  matching.py     health-matched replacement from the segment pool
  safety.py       isolation interlocks and contactor confirmation
  storage.py      safe storage checks
  routing.py      SecondCharge routing rules
  renew.py        RENEW challenge comparison
  service.py      the whole loop, with SQLite history and audit log
  api.py          FastAPI endpoints, serves the dashboard
web/              dashboard (index.html, app.js, styles.css, engine.js)
docs/index.html   single-file build of the dashboard for GitHub Pages (python tools/build_pages.py)
tests/            pytest suite
```

## API

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/api/telemetry` | Gateway posts a batch of readings |
| POST | `/api/simulate/tick?hours=N` | Run the simulated gateway for N hours |
| GET | `/api/fleet` | All buses, segment health, status counts, saving per swap |
| GET | `/api/buses/{bus_id}` | One bus with each segment's keep/replace decision |
| GET | `/api/segments/{id}` | Segment state and its last 48 readings |
| GET | `/api/decisions` | Swap queue |
| GET | `/api/forecast` | Segments to order per month |
| GET | `/api/match/{id}` | Health-matched replacement |
| POST | `/api/isolate/{id}` | Run interlocks and open contactors |
| POST | `/api/swap/{id}` | Swap and close the job |
| GET | `/api/storage` | Storage checks and routing for removed segments |
| POST | `/api/test/{id}` | Record a lab capacity test |
| POST | `/api/documents/{id}` | Record a missing document |
| POST | `/api/route/{id}/apply` | Send a segment to its destination |
| GET | `/api/renew` | RENEW comparison |
| GET, PUT | `/api/config` | Read or change assumptions |
| GET | `/api/events` | Audit trail |

## Assumptions

All numbers live in `ecoswap/config.py` and can be changed in the dashboard's Assumptions page. They are demo values, not measured data: a 350 kWh pack in five 70 kWh segments, €70,000 per pack, 250 kWh of daily routes, and used segments priced at 60% of new × health. The fleet is fictional. Next step: run it on one real fleet's BMS data and a real pack price.

## Why now

From 18 February 2027, the EU Batteries Regulation requires a digital battery passport for every EV battery and every industrial battery above 2 kWh placed on the EU market. EcoSwap keeps a health record for every segment that follows it to its next use.
