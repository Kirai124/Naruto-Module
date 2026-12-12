# Update 0.20.0

## Sealed Beast Redux – Fixes
- **Frenzy startet nicht mehr automatisch.** Ist Twisted Chakra höher als Chakra, zeigt der Tracker „Frenzy fällig“ und es kommt eine Chat-Nachricht an Spieler und GM. Ausgelöst wird Frenzy über den Tracker-Button.
- Die Prüfung läuft nur noch bei Chakra-Änderungen, nicht mehr bei jedem Treffer.
- **Dormant Beast endet nach 10 Runden** (1 Minute). Die verbleibenden Runden stehen im Tracker. Während Frenzy bleibt es aktiv.
- **Lange Rast / volle Rast** setzt Twisted Chakra auf 0 und beendet Dormant Beast und Frenzy.
- Das Twisted-Awakening-Budget zählt nur noch Sealed-Beast-Talente.

## Mangekyo Redux (neu, nach dem Homebrewery-Quelltext)
- Class Mod mit Stufen 1–5 (Charakterlevel 8/10/13/15/18), Malefic DC `12 + Stufe + Prof`, Angriff `2 × Prof + Stufe`.
- **Tracker** (Sheet-Leiste + Header-Button): Mangekyo aktivieren (10 Minuten, 60 Minuten pro langer Rast), Burn, Darkness, Malefic Awakening, Susanoo.
- **Burn:** Arts addieren ihren Burn automatisch. Schwelle aus der Tabelle + Malefic Prodigy (1 pro 5 ungenutzte Punkte). Überschritten → kein Abbau bis zur vollen Rast, danach wird die Hälfte des Überschusses zu Darkness. 100 Darkness → blind.
- **Rasten:** kurze Rast −CON-Modifikator (1× pro langer Rast), lange Rast halbiert (1× pro voller Rast), volle Rast löscht. Mit Eternal Mangekyo bei jeder Rast, keine Darkness, Abschaltung ab 2× Schwelle.
- **Susanoo:** Susanoo-HP, Damage Reduction und Damage Threshold werden beim Schaden automatisch verrechnet. Stacked Susanoo übernimmt Rest-HP zum halben Preis, Unbreakable Susanoo +3 × Stufe. Button „Hälfte wiederherstellen“.
- **Talente** werden beim Hinzufügen geprüft: Budget, Voraussetzungen, Class-Mod-Stufe. Kagutsuchi I gibt die 5 Blaze-Release-Arts.
- **Mastered Mangekyo:** Art im Tracker wählen → 20 Bonuspunkte nur für deren Talente, −2 Chakra und −1 Burn.
- Arts sind nur mit aktivem Mangekyo nutzbar.

## Yin Seal / Yang Seal / Yin-Yang Release (System-Items, jetzt automatisiert)
- **Seal Release mit einem Klick:** wählt die Stufe (1 Minute / 10 Minuten ab Stufe 3 / 1 Stunde ab Stufe 5), gibt 2 Chakra-Würfel aus und sperrt 2 weitere bis zur vollen Rast, legt den Effekt an und beendet ihn nach Ablauf.
- **Yang Chakra Mode** (Yang Stufe 3): +4 statt +2, +20 ft, Fliegen, +3 Orbs.
- **Subsumed Wills** (+2 Yin Charges je Will) und **Bonds** (+10 Yang Chakra je Bond) erhöhen die Maximalwerte automatisch.
- Yin- und Yang-Arts gehen nur mit aktivem Seal. Mit aktivem Yang Seal werden normale Jutsu mit **Yang Chakra** bezahlt (D 3, C 7, B 11, A 15, S 20, +5 Combination).
- **The Avenger / The Savior:** Charges und Yang Chakra zu Zugbeginn je nach Verbündeten in 30 ft. **Alone** blockiert Yin-Arts auf Stufe 5, wenn Verbündete nah sind (Soulmate ausgenommen).
- **Varianten** (Imperfect/Adept/Expert/Superior): 1× pro voller Rast, 10 Minuten, Bonus-Charges/Orbs.
- **Yin-Yang-Arts:** 1× pro voller Rast, Hinweis an den Partner.

# Update 0.20.1
- **Yin Seal, Yang Seal und Yin-Yang Release liegen jetzt als eigene Kopie** im Kompendium „N5eB Custom Class Mods“ (Ordner „Yin & Yang Seals“). Sie bleiben erhalten, auch wenn das System sie entfernt. Die Automatisierung funktioniert mit unserer Kopie und mit den System-Items.
- **Fix: Art-DC und Art-Angriff zeigten 0.** Yin/Yang Save DC = 10 + ½ Charakterlevel + Prof, Angriff = ½ Charakterlevel + Seal-Stufe + Prof. Bei bereits vergebenen Seals wird der Wert beim nächsten Laden automatisch repariert.
- Yin-Yang-Arts haben eine eigene DC-/Angriffsformel (Partner wird mit gleicher Stufe angenommen).
- Mangekyo- und Seal-Tracker aktualisieren sich jetzt sofort, wenn Talente hinzukommen oder sich am Charakter etwas ändert.
