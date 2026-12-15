# TroubleTicket

Ein schlankes, vollwertiges Ticketsystem, das **komplett im Browser** läuft – eine einzige HTML-Datei, kein Server,
keine Installation. Teams teilen ihre Tickets über einen gemeinsamen **Cloud-Ordner** (OneDrive, Nextcloud, Dropbox …).

🇬🇧 [English version](README.md) · 🇩🇪 Deutsch

![Dashboard](screenshots/dashboard.png)

> Alle Screenshots zeigen erfundene Beispieldaten.
>
> **Stand: frühe Version.** Der Team-Sync ist automatisch getestet, aber noch nicht mit echten Geräten und Cloud-Ordnern erprobt. Bitte regelmäßig sichern.

## Start

- **[`TroubleTicket.html`](TroubleTicket.html) herunterladen** („Download raw file“) und per Doppelklick in **Chrome oder Edge** öffnen (offline lauffähig).
- Der Einrichtungsassistent führt durch: **neues Team** (mit Vorlage), **bestehendem Team beitreten**
  (Cloud-Ordner wählen) oder **Sicherungsdatei laden**.
- Vorlagen: IT-Helpdesk, Kundenservice, Haustechnik/Facility, Allgemein – jeweils mit Ticket-Typen, Feldern,
  Workflows, SLA und Beispielregeln. Alles lässt sich danach ändern.

## Funktionen

| Bereich | Was es kann |
|---|---|
| **Dashboard** | Offen, mir zugewiesen, nicht zugewiesen, SLA, heute erledigt; Eingang vs. erledigt je Woche; Verteilung nach Status, Priorität, Typ, Bearbeiter; älteste offene Tickets |
| **Tickets** | Ansichten (Mir zugewiesen, Alle offenen, SLA gefährdet …), Filter, eigene gespeicherte Ansichten, Sammelaktionen, CSV-Export, Tastatur `j`/`k`/`Enter`/`c`/`/` |
| **Board** | Spalten = Workflow-Status; Karten ziehen führt den passenden Übergang aus (nur erlaubte Ziele leuchten auf) |
| **Ticket** | Statusknöpfe = erlaubte Übergänge, Felder inline bearbeiten, Verlauf, öffentliche Antworten und interne Notizen, `@Erwähnungen`, SLA-Uhr, Schlagwörter |
| **Rollen** | Admin · Bearbeiter · Melder (sieht nur eigene Meldungen) · Leser; optional PIN je Profil |
| **Workflows** | Grafischer Editor: Status ziehen, Übergang vom Griff auf einen anderen Status ziehen, Rollen/Pflichtfelder/Kommentarpflicht je Übergang, Prüfung live, Rückgängig, Zoom |
| **Automatisierung** | „Wenn Ereignis und Bedingungen, dann Aktionen“: zuweisen (Person, Gruppe, reihum, geringste Last), Status/Feld/Schlagwort setzen, Kommentar/Notiz mit Platzhaltern, benachrichtigen, Folgeticket. Zeitgesteuert: SLA-Warnung/-Verletzung, Stillstand, täglich. Testlauf und Protokoll je Regel |
| **SLA** | Reaktions- und Lösungszeit je Priorität, Geschäftszeiten mit Feiertagen je Bundesland, Pause im Status „wartend“ |
| **Team-Sync** | Drei-Wege-Abgleich über eine Datei im Cloud-Ordner; Kommentare sind eigene Datensätze und gehen nie verloren; Ticketnummern mit Gerätekürzel (`A-17`, `B-3`) – nie doppelt, auch offline |
| **Sonstiges** | Glocke mit Benachrichtigungen (optional Desktop), Befehlspalette `Strg+K`, Minimal-Ansicht `Alt+M`, automatische Sicherungen mit Verlauf, Verschlüsselung (AES-GCM) der Cloud-Datei, Designs hell/dunkel/…, Deutsch/Englisch |

## Screenshots

| | |
|---|---|
| ![Board](screenshots/board.png) **Board** | ![Ticket](screenshots/ticket.png) **Ticket mit Verlauf und SLA** |
| ![Workflow](screenshots/workflow.png) **Workflow-Editor** | ![Regel](screenshots/regel.png) **Automatisierung** |
| ![Liste](screenshots/tickets.png) **Ticketliste** | ![Dunkel](screenshots/dashboard-dunkel.png) **Dunkles Design** |
| ![Einrichtung](screenshots/einrichtung.png) **Einrichtung** | <img src="screenshots/handy.png" alt="Handy" width="240"> **Auf dem Handy** |

## Wichtig zur Sicherheit

**Rollen und PIN sind eine Ordnung im Team, keine Zugriffssicherheit.** Wer die Datei im Cloud-Ordner lesen kann,
kann alle Daten lesen – egal welche Rolle er in der App hat. Echte Abschottung braucht getrennte Ordner.
Gegen neugierige Cloud-Anbieter hilft die optionale **Verschlüsselung** (Einstellungen → Verschlüsselung):
Dann liegt im Ordner nur verschlüsselter Text; das Passwort muss jedes Teammitglied kennen.

## Wie die Zusammenarbeit funktioniert

- Jede Person öffnet die App auf dem eigenen Gerät und wählt denselben Cloud-Ordner.
- Eigene Änderungen werden nach wenigen Sekunden geschrieben, fremde regelmäßig und beim Zurückkehren ins Fenster geholt.
- Ändern zwei Personen gleichzeitig **verschiedene Felder** eines Tickets, bleiben beide Änderungen erhalten. Bei
  **demselben Feld** gewinnt die neuere; Status, Typ und SLA-Uhr zählen dabei als ein Feld. Kommentare und Verlauf
  sind davon nie betroffen.
- Workflows, Regeln und andere Einstellungen werden als Ganzes abgeglichen: die neuere Fassung gilt. Dasselbe gilt
  für Konfliktkopien, die das Cloud-Programm anlegt.
- Zeitgesteuerte Regeln (SLA, Stillstand, täglich) laufen auf jedem Gerät, auf dem sie eingeschaltet sind;
  Markierungen im Verlauf verhindern doppelte Ausführung weitgehend. Am besten übernimmt das ein Gerät, das tagsüber läuft.
- Gelöschte Tickets landen im Papierkorb (Verwaltung) und lassen sich wiederherstellen.

## Entwicklung

```bash
npm install
npm run dev     # Entwicklungsserver
npm test        # vitest (Workflows, Regeln, SLA, Rechte, Abfragen, Sync zweier Geräte, Krypto, Sicherungen)
npm run build   # Typprüfung + TroubleTicket.html
```

Technik: Vite, TypeScript ohne Framework, Dexie (IndexedDB), `vite-plugin-singlefile`.

```
src/db/        Schema, Vorlagen, Grunddaten
src/logic/     Tickets (einzige Schreibstelle), Workflow, Regel-Engine, SLA, Rechte, Abfragen, Benachrichtigungen, Sitzung
src/io/        Cloud-Sync, Sicherungen, Verschlüsselung, Export
src/components Workflow-Editor, Filter, Diagramme, Befehlspalette, Kopfzeile
src/views/     Dashboard, Liste, Board, Ticket, Neu, Anmeldung, Einstellungen, Assistent, Verwaltung
```

## Bekannte Grenzen

- Team-Sync braucht Chrome oder Edge am PC.
- Keine Dateianhänge, kein E-Mail-Eingang oder -Versand.
- Fälligkeiten lassen sich setzen, aber nicht filtern; es gibt keine Erinnerung.
- CSV-Export: Texte, die mit `=` beginnen, kann Excel als Formel ausführen.

## Lizenz

[MIT](LICENSE)
