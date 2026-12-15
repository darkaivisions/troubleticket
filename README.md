# TroubleTicket

🇬🇧 English · 🇩🇪 [Deutsche Version](README.de.md)

**A complete ticket system in a single HTML file.** No server, no installation, no account. Teams share their tickets through a cloud folder they already have (OneDrive, Nextcloud, Dropbox …).

![Dashboard](screenshots/dashboard.png)

> All screenshots show made-up sample data in the German interface. The app is available in English and German.
>
> **Status: early version.** Team sync is covered by automated tests but has not yet been tried with real devices and cloud folders. Back up regularly. See [Known limits](#known-limits).

---

## Quick start

1. **Download [`TroubleTicket.html`](TroubleTicket.html)** (use the “Download raw file” button).
2. **Double-click it** and open it in Chrome or Edge. It works offline.
3. The setup wizard lets you start a new team, join an existing one or load a backup. Tick the sample data box to try things out.

Templates: IT help desk, customer service, facility management, generic.

---

## Features

- **Tickets**: custom fields, public replies and internal notes, `@mentions`, tags, full history.
- **List and board**: filters, saved views, bulk actions, keyboard control, CSV export, drag cards between allowed statuses.
- **Dashboard**: open tickets, SLA state, created vs. resolved, load per person.
- **Workflow editor**: draw statuses and transitions; set roles, required fields and comments per step.
- **Automation**: “when, and, then” rules with time triggers, round-robin or least-load assignment, and a dry run.
- **SLA**: response and resolution times per priority, business hours and German public holidays.
- **Team sync**: one file in a shared folder. Simultaneous changes to different fields of a ticket are merged; for the same field the newer change wins.
- **Backups** with version history and optional AES-256 encryption.
- 11 themes, command palette (`Ctrl+K`), usable on a phone.

---

## Screenshots

| | |
|---|---|
| ![Board](screenshots/board.png) **Board** | ![Ticket](screenshots/ticket.png) **Ticket with history and SLA** |
| ![Workflow](screenshots/workflow.png) **Workflow editor** | ![Rule](screenshots/regel.png) **Automation rule** |
| ![List](screenshots/tickets.png) **Ticket list** | ![Dark](screenshots/dashboard-dunkel.png) **Dark theme** |
| ![Setup](screenshots/einrichtung.png) **Setup wizard** | <img src="screenshots/handy.png" alt="Phone view" width="240"> **On a phone** |

---

## Privacy & security

- Data stays in your browser and in the folder you choose. There is no server.
- **Roles and PINs organise work; they are not access control.** Anyone who can read the cloud folder can read all data.
- Optional encryption protects the cloud file, backup files and exports from the cloud provider. Everyone in the team needs the password; without it the data cannot be recovered.

## Known limits

- Team sync needs Chrome or Edge on a computer.
- No file attachments, no incoming or outgoing email.
- Due dates can be set but not filtered, and there are no reminders.
- If the cloud program creates a conflict copy, the newer version of each ticket wins as a whole. Comments are kept.
- CSV export: Excel may run text starting with `=` as a formula.

## Development

```sh
npm install
npm run dev      # development server
npm test         # unit tests
npm run build    # type check + TroubleTicket.html
```

Vite, TypeScript without a framework, [Dexie](https://dexie.org) (IndexedDB).

## License

[MIT](LICENSE)
