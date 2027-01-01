# NeuStimme

[English · Installation guide](README.md) · [Windows-Test](https://github.com/SatsuyaSystems/NeuStimme/actions/workflows/windows.yml)

**Built with Fish Audio** · Lokales Studio für Sprache, Musik und Soundeffekte unter Windows x64 und Linux x86-64. Für Sprache nutzt NeuStimme [s2.cpp](https://github.com/rodrigomatta/s2.cpp) und [Fish Audio S2 Pro Q4_K_M](https://huggingface.co/rodrigomt/s2-pro-gguf). Optional erzeugst du Songs und Instrumentals mit [ACE Music](https://github.com/ACE-Music/ACE-Music-V1-Flash) und Geräusche mit [Stable Audio 3](https://github.com/Stability-AI/stable-audio-3).

Unter **Sprache** kannst du Stimmen speichern, Dialoge vertonen und Sprache als Mono-WAV mit 44,1 kHz exportieren. Unter **[Musik](#musik)** erstellst du Songs mit eigenen Texten, KI-Texten oder rein instrumental und exportierst sie in Stereo mit 48 kHz. Unter **[Soundeffekte](#soundeffekte)** erstellst du einzelne Geräusche und Klangkulissen. Öffne oben **[Studio](#studio)**, um diese Aufnahmen auf einer gemeinsamen Zeitleiste zu mischen. Die Live-Anzeige zeigt CPU, RAM, GPU und VRAM des Rechners.

## Windows 11 x64

1. Installiere [Python 3.12 für 64 Bit](https://www.python.org/downloads/windows/) mit dem Python-Launcher, [Git für Windows](https://git-scm.com/download/win) und [CMake ab 3.24](https://cmake.org/download/). Wähle im CMake-Setup die Option zum Hinzufügen zum PATH.
2. Installiere die [Visual Studio 2022 Build Tools](https://visualstudio.microsoft.com/vs/older-downloads/) mit **Desktopentwicklung mit C++**, MSVC v143 für x64 und einem Windows SDK. Visual Studio 2022 mit diesen Komponenten funktioniert ebenfalls.
3. Für NVIDIA installierst du nach Visual Studio einen passenden Treiber und das [CUDA Toolkit](https://developer.nvidia.com/cuda-toolkit-archive) mit Visual-Studio-Integration. Für die RTX-50-Serie verwende CUDA 12.8 oder neuer. Der Treiber allein enthält keinen CUDA-Compiler. Hier ist [NVIDIAs Windows-Anleitung](https://docs.nvidia.com/cuda/cuda-installation-guide-microsoft-windows/).
4. Lade [die ZIP-Datei](https://github.com/SatsuyaSystems/NeuStimme/archive/refs/heads/main.zip) herunter und entpacke sie in einen kurzen, beschreibbaren Pfad ohne Umlaute oder Sonderzeichen, etwa `C:\NeuStimme`. Du kannst das Repository auch mit Git klonen. Öffne im Ordner eine neue Eingabeaufforderung.
5. Starte `install.cmd`. Das Skript richtet eine eigene Python-Umgebung ein, kompiliert beide Programme, lädt das 3,57 GB große Modell und prüft die Dateien. Plane zusätzlich zu den Entwicklerwerkzeugen rund 12 GB freien Speicher und Zeit für den ersten Build ein.
6. Starte `start.cmd`. Lass das Fenster offen. Mit **Strg+C** beendest du den Server darin. Später reicht `start.cmd`.

Wähle für die Installation einen der folgenden Befehle. Die Automatik prüft, ob der CUDA-Compiler im PATH liegt.

| Installation | Befehl |
| --- | --- |
| Automatisch | `install.cmd` |
| Nur CPU | `install.cmd --backend cpu` |
| NVIDIA CUDA | `install.cmd --backend cuda` |

Findet CMake Visual Studio nicht, prüfe die C++-Komponenten und das SDK. Bei CUDA-Problemen prüfe `nvcc --version` und die [Kompatibilitätstabelle von NVIDIA](https://docs.nvidia.com/cuda/cuda-installation-guide-microsoft-windows/). Du kannst jederzeit die CPU-Installation ausführen. Für GPU-Beschleunigung ist danach eine erneute Installation mit CUDA erforderlich. Windows nutzt libsndfile aus SoundFile und FFmpeg aus imageio-ffmpeg. Die CPU-Temperatur ist unter Windows nicht verfügbar.

## Linux x86-64

Unter Ubuntu mit Python ab 3.11 und CMake ab 3.24 installierst du zuerst die Abhängigkeiten.

```bash
sudo apt install git curl python3 build-essential cmake patch xz-utils libsndfile1 libsoundtouch1
git clone https://github.com/SatsuyaSystems/NeuStimme.git
cd NeuStimme
./install.sh --cpu
./start.sh
```

Für NVIDIA ersetze `./install.sh --cpu` durch `./install.sh`. Das Skript installiert CUDA 13.2, CMake und Ninja im Projektordner. Du brauchst einen passenden NVIDIA-Treiber und einen kompatiblen C++-Compiler. Standardmäßig erkennt das Skript die lokale GPU. Auf einer RTX 5070 Laptop kannst du das Ziel auch mit `CUDA_ARCH=120a-real ./install.sh --rebuild` vorgeben. Zum Beenden des Benutzerdienstes nutze `./stop.sh`, im Vordergrund **Strg+C**.

## Modelle löschen

Klicke beim installierten Modell auf den Papierkorb und bestätige den Namen. Du findest die Liste unter **StimmenStudio → Sprachmodell** (S2 und Whisper), **Musik → Modelle** (einschließlich HTDemucs und SoulX-Singer SVC) und **Effekte → Modelle**. Beende vorher laufende Aufträge und Transkriptionen. Stimmen, Aufnahmen, Projekte und gemeinsam genutzte Dateien bleiben erhalten.

Du kannst auch das letzte Sprachmodell löschen. NeuStimme startet weiterhin. Lade für neue Sprachaufnahmen wieder eine S2-Variante herunter. Whisper wird bei der nächsten Transkription automatisch geladen. Für die Gesangsumwandlung müssen sowohl HTDemucs als auch SoulX-Singer SVC installiert sein.

## Sprache und Modell auswählen

Die Oberfläche startet auf **Englisch**. Wähle oben **DE** für Deutsch oder **EN** für Englisch. Der Browser merkt sich die Auswahl. Dein Text bleibt beim Wechsel erhalten. Die gesprochene Sprache richtet sich nach dem eingegebenen Text.

Unter **Stimme & Klang → Modell** klickst du auf **Laden**, bestätigst die Größe und klickst nach der Prüfung auf **Auswählen**. Das Modell bleibt auf der Festplatte. Du kannst den Download pausieren und fortsetzen. Die Auswahl gilt für die nächste Aufnahme. Im Verlauf siehst du, welches Modell zum Einsatz kam.

| S2-Pro-Variante | Download | Geschätzter VRAM bei vollständiger GPU-Auslagerung |
| --- | ---: | ---: |
| Q4_K_M · Standard | 3,57 GB | ca. 7,2 GB |
| Q5_K_M | 4,03 GB | ca. 7,7 GB |
| Q6_K | 4,53 GB | ca. 8,2 GB |
| Q8_0 | 5,63 GB | ca. 9,3 GB |
| F16 | 9,91 GB | ca. 13,6 GB |

Alle Varianten nutzen dasselbe Modell mit unterschiedlicher Präzision. Geringere Quantisierung kann mehr Details erhalten. Wie hörbar das ist, hängt von Stimme und Text ab. Bei 8 GB VRAM empfehlen wir zum Einstieg Q4_K_M und die automatische Berechnung. Die Schätzungen beruhen auf dem [Speicherbeispiel von s2.cpp](https://github.com/rodrigomatta/s2.cpp#understanding-vram-usage) zuzüglich der Differenz der [Dateigrößen](https://huggingface.co/rodrigomt/s2-pro-gguf/tree/main). Plane zusätzlichen Platz für Desktop und andere Programme ein. Für jeden Download prüft die App vor der Freigabe die SHA-256-Prüfsumme.

## Modi für Windows und Linux

Wähle den Modus unter dem Textfeld. Der Browser merkt sich die Auswahl unabhängig davon, ob du auf der CPU oder GPU rechnest.

| Modus | Einsatz |
| --- | --- |
| **Standard** (Voreinstellung) | Gibt den Modellspeicher nach jeder Aufnahme frei. |
| **Turbo** | Hält S2 geladen, damit weitere Aufnahmen schneller starten. |
| **Live** | Hält S2 geladen und spielt eine gepufferte Vorschau ab, während die WAV entsteht. |

Bei Aussetzern erhöht Live den Puffer. Ob die Wiedergabe durchgehend in Echtzeit läuft, hängt von Hardware und Auslastung ab. Satzpausen sind auch in der Vorschau hörbar. Tempo und Tonhöhe gelten für die gespeicherte WAV. Stille kürzen und Lautstärke ausgleichen kannst du in Standard und Turbo. Mit **Vorschau stoppen** läuft die Aufnahme weiter. **Abbrechen** beendet sie.

**Entladen** gibt Speicher frei und behält die Moduswahl bei. Der Wechsel zu Standard entlädt ein ungenutztes Modell ebenfalls. Turbo und Live starten einen zusätzlichen lokalen s2.cpp-Prozess auf einem temporären Loopback-Port. Er kann nach dem Schließen des Tabs weiterlaufen. Unter **Leistung** kannst du das Modell nach 5, 15, 30 oder 60 Minuten Inaktivität automatisch entladen lassen. Die Voreinstellung ist **Nie**.

### Hardware testen

Öffne **Leistung → Benchmark starten**. Das Studio misst Turbo und Live mit dem ausgewählten Modell, einem kurzen Beispielsatz und einer Zufallsstimme. Die Testaufnahmen werden verworfen. Ein Echtzeitfaktor (RTF) von 1,5 bedeutet, dass eine Sekunde Sprache 1,5 Sekunden Rechenzeit braucht. Die Ladezeit wird separat angezeigt. Die Messung ist eine Momentaufnahme. Mit **Übernehmen** wählst du den empfohlenen Modus, die automatische Gerätewahl und einen Startpuffer für dieses Modell im aktuellen Browser.

Die Automatik kann bei wenig Grafikspeicher auf die CPU wechseln. Vor dem nächsten Auftrag prüft sie, ob die GPU wieder genug freien Speicher hat. Live passt den Wiedergabepuffer während der Berechnung an.

## Erste Aufnahme

- Öffne [NeuStimme auf diesem Rechner](http://127.0.0.1:7860/) und wähle **Sprache**, um den **Editor** zu öffnen. Zum Ausprobieren reicht die Zufallsstimme. Gib den Text in der Sprache ein, die du hören möchtest. Probiere **Guten Morgen! Wie geht es dir heute?** oder **Good morning! How are you today?**
- Nutze nur deine eigene Stimme oder Aufnahmen mit Erlaubnis. Wähle eine WAV- oder MP3-Datei mit höchstens 25 MiB oder klicke auf **Aufnehmen** und erlaube dem Browser den Mikrofonzugriff. Die Mikrofonaufnahme endet spätestens nach 60 Sekunden. Ideal sind 10–30 Sekunden klare Sprache von einer Person. Gib den genauen Wortlaut ein. Lange Referenzen verarbeitet die CPU beim ersten Mal und speichert das Profil.
- Wähle eine Emotion oder füge Tags wie `[whisper]` ein. Eine Satzpause von 0,60 s fügt zwischen einzeln erzeugten Sätzen 600 ms Stille ein. Das dauert länger und die natürliche Stille kann hinzukommen. Bei null bestimmt das Modell die Pausen. Die separate Abschnittspause gilt bei automatischer Aufteilung über 330 Zeichen.
- Markiere einen Abschnitt und öffne den **Emotionseditor**. Wähle eine Emotion oder „Neutral“ und klicke auf **Übernehmen**. Über die Schaltflächen unter dem Text kannst du bis zu 24 Abschnitte bearbeiten oder ihre Emotion entfernen. Für den übrigen Text gilt die allgemeine Emotion. Jeder Wechsel startet eine eigene Berechnung. An Satzgrenzen klingt das meist am natürlichsten. Wenn du eine Aufnahme aus dem Verlauf wiederverwendest, erscheinen der Originaltext und seine Abschnittseinstellungen.
- Trage im **Aussprache-Wörterbuch** ein Wort oder eine Wortgruppe ein und schreibe die gewünschte Aussprache dazu, etwa „SQL“ und „Ess Ku Ell“. NeuStimme speichert bis zu 200 Einträge in `data/pronunciations.json`. Die Suche ignoriert Groß- und Kleinschreibung, bevorzugt längere Wortgruppen und lässt Sprach-Tags unverändert. Für neue Sprach- und Dialogaufträge gilt der Stand beim Einreihen. Erzeuge eine vorhandene Dialogzeile erneut, um eine Änderung zu hören. Die Aussprache hängt von Stimme und Sprache ab.
- Beginne mit automatischer Berechnung. Bei knappem VRAM kann die CPU Teile übernehmen. Die reine CPU-Berechnung kann lange dauern. Tempo und Tonhöhe werden in die WAV-Datei übernommen.
- Beim Löschen einer Stimme verschwinden Aufnahme, Abschrift und Profil. Bereits erzeugte WAV-Dateien kannst du im Verlauf separat löschen.

## StimmenStudio

Wähle oben den Reiter **StimmenStudio** zwischen **Sprache** und **Musik**. Beim Wechsel in einen anderen Arbeitsbereich bleiben der Prompt, die Regler und die Vorschau erhalten. Unter **Meine Stimmen** kannst du gespeicherte Stimmen anhören und direkt abwandeln.

### Stimme per Prompt erzeugen

1. Öffne **StimmenStudio → Per Prompt** und wähle **Neue Stimme · VoiceDesign**. Beschreibe unter **Stimmklang** die Person, etwa „Eine ältere Frau mit warmer, tiefer und leicht rauchiger Stimme“. Gib unter **Sprechstil** optional an, wie sie sprechen soll, etwa „Ruhig, neugierig, kurze Pausen“. Beide Felder erlauben je 360 Zeichen. [Qwen3-TTS VoiceDesign](https://huggingface.co/Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign) deutet beide Angaben zusammen und benötigt keine Aufnahme.
2. Wähle die Sprache und gib einen kurzen **Probetext** mit bis zu 160 Zeichen ohne Tags ein. Wähle 1, 2, 4 oder 8 Varianten. Eine Beschreibung ergibt verschiedene Interpretationen. Für gezielte Vergleiche schreibe pro Zeile eine Alternative. Bei je zwei Zeilen und vier Varianten entstehen alle vier Kombinationen.
3. Unter **Abweichung je Einstellung** kannst du zusätzlich einzelne Klangeigenschaften variieren. Bei 0 bleibt der jeweilige Regler fest. Die generierte Stimme selbst kann sich trotzdem ändern. Höre die nummerierten Ergebnisse an, prüfe die Abschrift und speichere jeden Favoriten einzeln vor der nächsten Berechnung oder dem Schließen des Fensters. Gespeicherte Stimmen kannst du in S2 und im Mixer verwenden.
4. Für den bisherigen Modus wähle **Zufallsstimme · S2** oder eine gespeicherte Stimme. Beschreibe die gewünschte Sprechweise in bis zu 160 Zeichen. Diese einzelnen S2-Aufnahmen erscheinen im Verlauf.

### Stimmen mischen und gezielt abwandeln

Öffne **StimmenStudio → Stimmen mischen**. Verwende nur eigene oder freigegebene Aufnahmen. Text und Länge dürfen sich unterscheiden.

1. Wähle A und B und höre mit ▶ die Originale an. Ziehe den Regler nach links für mehr A und nach rechts für mehr B. Über **+ Dritte Stimme** erhältst du drei gekoppelte Regler.
2. Gib einen kurzen Probetext ein und klicke auf **Mischstimme erzeugen**. Das lokale Modell mischt die Sprecherprofile und spricht den Text mit einer einzelnen Stimme. 50/50 gewichtet beide Profile gleich, kann aber je nach Aufnahme näher an einer der Stimmen liegen. 0 % schließt eine Stimme aus. Bei 100 % übernimmt die App das Original samt Abschrift. Speichere die Vorschau als neue Stimme für S2. Bei neuen Texten kann der Klang abweichen.
3. Für einen Vergleich wähle **4 Varianten** und unter **Abweichung je Einstellung** für das Mischverhältnis ±15 Prozentpunkte. Aus 50/50 entstehen 35/65, 45/55, 55/45 und 65/35. Bei drei aktiven Stimmen kannst du die Abweichung für jede Stimme begrenzen. Mindestens zwei Anteile müssen beweglich bleiben. Das Modell berechnet die Serie zusammen. Danach kannst du sofort zwischen den Nummern wechseln. Die Regler gelten für die nächste Berechnung. Speichere vorher deine Favoriten.

Der Mixer nutzt [Qwen3-TTS 1.7B Base](https://huggingface.co/Qwen/Qwen3-TTS-12Hz-1.7B-Base) in einer eigenen CUDA-Umgebung unter `%LOCALAPPDATA%/NeuStimme/blend`. Auf einem weiteren Windows-PC mit uv installiert `py -3.12 install_blend.py` beide Modelle und die Abhängigkeiten. Zum Mischen werden geladene Sprach- und Musikmodelle aus dem Grafikspeicher entladen.

#### Einzelne Stimme bearbeiten

Wähle nur A und öffne **Einzelne Stimme bearbeiten**. Die folgenden Effekte laufen im Browser.

1. Passe Tonhöhe, Formanten, Helligkeit, Resonanz, Rauheit und Tempo an. **Jünger** und **Reifer** sind Voreinstellungen für diese Regler. Die Formanten verschieben die Resonanzfrequenzen der Stimme. Beginne mit kleinen Änderungen. Extreme Werte können künstlich klingen. Das Tempo bleibt so begrenzt, dass die vollständige Referenz 1–60 Sekunden lang ist.
2. Wähle eine Vorschau oder 2, 4 oder 8 **Varianten**. Für eine reine Resonanzanhebung öffne **Zielbereiche und Grenzen**, klicke **Alle Werte festsetzen** und trage in der Zeile **Resonanz** als Minimum 5 und als Maximum 15 ein. Bei einer unbearbeiteten Stimme ergeben sich für vier Varianten +5, +8, +12 und +15 %. Über die Nummern hörst du jede Fassung und siehst ihre Einstellungen.
3. Gib einen Namen ein und klicke auf **Als neue Stimme speichern**. Die Vorschau wird mit der geprüften Abschrift als eigenständige Stimme gespeichert und ausgewählt. Die Originale bleiben unverändert. Du kannst weitere Varianten derselben Serie einzeln speichern. Das S2-Profil entsteht bei der ersten Sprachsynthese. Bei neuem Text kann der Klang von der Referenz abweichen.

#### Eine Auswahl schrittweise verfeinern

Wähle eine nummerierte Hörprobe aus einem Prompt, einer Mischung oder einer Einzelbearbeitung. Für eine gespeicherte Stimme öffne **Meine Stimmen → Abwandeln** und erzeuge zuerst Varianten.

1. Wähle direkt unter der Hörprobe 2, 4 oder 8 Varianten. In **Was soll sich ändern?** kannst du zum Beispiel „Etwas wärmer, mehr Resonanz, Tempo gleich lassen“ schreiben. **Stärke des Prompts** bestimmt die Größe der vorgeschlagenen Änderungen gegenüber der Auswahl. Prüfe die angezeigten Werte vor dem Erzeugen.
2. Klicke auf **Varianten aus der Auswahl erzeugen** und höre die neue Runde an. Der Browser berechnet alle Änderungen aus der ersten Aufnahme dieser Serie. Text und Sprechweise bleiben erhalten. Wähle erneut deinen Favoriten und wiederhole den Schritt nach Bedarf.
3. Mit **Ausgangsvariante anhören** vergleichst du die aktuelle Fassung mit ihrem direkten Vorgänger. **Vorherige Runde** bringt die vorherige Auswahl zurück. Du kannst bis zu acht Runden zurückgehen. Sichere Favoriten vor dem Zurückgehen, einem neuen Auftrag oder dem Neuladen über **Als neue Stimme speichern**.

#### Grenzen für eine Bearbeitungsserie

Die Bearbeitung läuft lokal im Browser ohne Qwen TTS. Eine Wortliste mit deutschen und englischen Klangbeschreibungen steuert die sechs Regler. Kurze Anweisungen mit Kommas funktionieren am besten. Die Vorschau zeigt, was erkannt wurde. Neue Betonungen oder beliebige Emotionen lassen sich damit nicht erzeugen.

- **Zielbereiche und Grenzen** verwendet absolute Reglerwerte. Gleiche Werte setzen eine Eigenschaft fest. Mit ↺ kehrt eine Zeile zur automatischen Berechnung zurück. Manuell eingetragene Werte haben Vorrang vor Zahlen im Prompt wie „Resonanz von 5 bis 15“. Für beide gilt der angegebene Bereich unabhängig von der Promptstärke. „Mehr Resonanz“ geht dagegen von der aktuellen Auswahl aus.
- **Maximale Abweichung vom Original** begrenzt den nutzbaren Regelweg je Eigenschaft über die Runden hinweg. Bei 20 % darf sich die Resonanz um höchstens 20 Prozentpunkte und die Tonhöhe um höchstens 1,2 Halbtöne ändern. Der Wert misst keine akustische Ähnlichkeit. Die Grenze gilt ab der Aufnahme, auf der die Serie aufbaut. Öffnest du eine gespeicherte Variante als eigene Stimme, beginnt eine neue Serie.
- Bei widersprüchlichen Grenzen bleibt die Erzeugung gesperrt. Gibt der Bereich weniger unterschiedliche Einstellungen her als gewünscht, erscheint die tatsächlich mögliche Anzahl.

## Warteschlange und Dialoge

- Während das Studio rechnet, kannst du Text und Einstellungen ändern und mit **Einreihen** weitere Aufträge absenden. Die Warteschlange fasst bis zu 50 wartende Aufträge. Jeder lässt sich separat abbrechen. Eingereihte Live-Aufnahmen landen ohne automatische Wiedergabe im Verlauf. Eingereichte Aufträge bleiben beim Neuladen der Seite erhalten. Das Beenden des lokalen Servers löscht die Warteschlange.
- Unter **Dialog** kannst du bis zu 50 Zeilen anlegen, verschieben und pro Zeile Stimme, Emotion und die anschließende Pause (0–5 Sekunden) wählen. **Dialog erzeugen** berechnet fehlende Zeilen der Reihe nach und verbindet sie zu einer WAV. Lass den Tab dafür geöffnet. Der Browser speichert den aktuellen Entwurf lokal. Die Einzelaufnahmen und die fertige WAV bleiben unabhängig voneinander im Verlauf.
- Eine geänderte Pause erfordert nur **Als WAV verbinden**. Mit **Neu erzeugen** ersetzt du eine einzelne Zeile im Entwurf. Neue Zeilen verwenden die aktuellen Einstellungen aus dem **Editor**. Bei gewähltem Live-Modus verwendet der Dialog Turbo.

## Musik

Öffne nach der Grundinstallation **Musik → Modelle** und wähle beim gewünschten Modell **Installieren**. Für eine NVIDIA-GPU mit 8 GB VRAM unter Windows 11 x64 oder Linux x86-64 starte mit **ACE Music V1 Flash · Auto**. ACE wählt die Präzision passend zur GPU. Lass den 8-GB-Modus aktiviert, damit Sprachmodell und Audiomodell nacheinander rechnen. Bei Flash kannst du mit denselben Gewichten 1–3 Durchläufe wählen. Zwei sind voreingestellt.

| Musikmodell | Modellgröße auf der Festplatte, ca. | Zieldauer |
| --- | ---: | ---: |
| ACE Music V1 Flash · Auto | bis 10,6 GB | 1–600 s |
| Flash · INT4 / INT8 / BF16 | 8,6 / 9,3 / 10,6 GB | 1–600 s |
| ACE-Step 1.5 Turbo · 0.6B | 7,7 GB | 10–600 s |
| YuE2 | 7,8 GB | 1–360 s |

Plane zusätzlichen Platz für die separate Laufzeitumgebung ein. Die Modelle liegen in `models/ace/`, die Programme in `runtime/ace/`. Wenn ein Download wegen einer Zeitüberschreitung abbricht, prüfe die Verbindung und klicke beim selben Modell erneut auf **Installieren**. NeuStimme verwendet bereits gespeicherte Pakete weiter. Details zum letzten Versuch stehen in `logs/ace-setup.log`.

- Beschreibe Stil, Instrumente und Stimmung. Lege die Dauer fest. Tempo (BPM) und Seed sind optional. Der Browser speichert den Entwurf lokal.
- Wähle **Eigener Text**, **KI-Text** oder **Instrumental**. Für KI-Text benötigst du ACE-Step 1.5 Turbo. Nenne in der Beschreibung auch das Thema und die Gesangssprache. Bei Flash oder YuE2 entlädt NeuStimme ACE-Step nach dem Schreiben. Über „Text und Einstellungen übernehmen“ im Verlauf kannst du den fertigen Songtext bearbeiten.
- Für **Spuren trennen** installiere unter **Modelle** HTDemucs (mit audio.cpp rund 95 MB). Für **Gesangsstimme** brauchst du zusätzlich SoulX-Singer SVC (1,59 GB). Beide arbeiten auf der CPU. Wähle eine gespeicherte eigene Stimme oder eine Aufnahme mit Erlaubnis.
- Sprache, Musik und Soundeffekte teilen sich eine Warteschlange. Beim Wechsel gibt NeuStimme den Grafikspeicher des bisherigen Modells frei. Im Verlauf findest du den Song als Stereo-WAV mit 48 kHz und 24 Bit. Bei Spurtrennung kannst du Gesang, Schlagzeug, Bass und übrige Instrumente einzeln herunterladen. Bei Stimmwandlung bleiben auch Originalmix und gewandelte Gesangsspur verfügbar.

### Songs bearbeiten und vergleichen

Für **Verlängern**, **Remix** und **Einsummen** wählt NeuStimme **ACE-Step 1.5 Turbo**. Unter **Neuer Song** kehrst du zum vorherigen Modell zurück. Wähle im Verlauf **Als Vorlage nutzen** oder importiere eine eigene Audiodatei bis 200 MB und 10 Minuten. Der Browser muss das Format lesen können. Beim Import speichert NeuStimme eine lokale Stereo-WAV mit 48 kHz und 16 Bit im Verlauf. Verwende nur Aufnahmen, die du bearbeiten darfst.

- **Verlängern** nutzt bis zu 30 Sekunden des Songendes als Kontext. Gib die gewünschte zusätzliche Dauer ab 10 Sekunden an. Der Übergang wird bis zu einer Viertelsekunde überblendet. Insgesamt sind höchstens 600 Sekunden möglich. Spurtrennung und Stimmwandlung sind hier deaktiviert.
- **Remix** orientiert sich am Original und an deiner Beschreibung des neuen Genres. Das Modell kann auch Melodie und Gesang verändern.
- **Einsummen** nimmt über **Melodie aufnehmen** bis zu eine Minute auf. Alternativ kannst du eine Datei auswählen. Kurze Motive werden auf zehn Sekunden wiederholt. ACE-Step nutzt die Vorlage als musikalische Orientierung. Die Tonfolge kann abweichen.
- Unter **Varianten** kannst du ein bis vier Fassungen mit unterschiedlichen Seeds gemeinsam einreihen. Die GPU bearbeitet sie nacheinander. Im Vergleich kannst du an derselben Stelle wechseln oder über **Vergleichen** bis zu vier Songs aus dem Verlauf zusammenstellen.
- **Automatisches Mastering** analysiert den Pegel aktiver Passagen, passt Bass und Höhen an, komprimiert laute Stellen und begrenzt Spitzen für beide Kanäle gemeinsam. Lass den Browser-Tab offen, bis die gemasterte Kopie im Verlauf liegt. Auch später kannst du **Kopie mastern** wählen. Das Original bleibt erhalten.

### Musikmodi

| Modus | Voreinstellung für Flash | Nach dem Song |
|---|---|---|
| Eco | 2 Durchläufe, 8-GB-Modus fest aktiv | Gibt den Speicher sofort frei. |
| Standard | 2 Durchläufe | Hält die Sitzung bis zu 2 Minuten offen. |
| Turbo | 1 Durchlauf, keine separate Partitur, schnellerer AB3-Sampler | Hält die Sitzung bis zu 10 Minuten offen und bereitet bei gestuftem Flash-Betrieb das Sprachmodell vor. |

Die Zahl der Flash-Durchläufe kannst du je Modus ändern. Turbo kann den Klang und die Komposition verändern. Bei ACE-Step und YuE2 regeln die Modi vor allem, wie lange die Sitzung offen bleibt. **Entladen** gibt den Speicher vorzeitig frei. Ein Modellwechsel, andere Durchläufe oder geänderte Speichereinstellungen erfordern eine neue Sitzung. KI-Text, Spurtrennung und Stimmwandlung nutzen eigene Sitzungen, die nach dem Auftrag enden.

Auf NVIDIA-GPUs nutzt Flash ohne Spurtrennung direkt die lokale ACE-Pipeline. Dadurch entfällt der zusätzliche Testsong beim Start. Im 8-GB-Modus teilen sich Sprach- und Audiomodell die GPU weiterhin nacheinander. Der erste Lauf kann durch die Kompilierung länger dauern.

Für einen eigenen Vergleich installiere **Flash · Auto** und lasse die GPU während des Tests frei. Unter Linux startest du `python3 -I tests/music_benchmark.py`, unter Windows `.venv\Scripts\python.exe -I tests\music_benchmark.py`. Das Skript misst pro Modus zwei sechssekündige Instrumentals mit identischem Prompt und Seed und entfernt die Testdateien anschließend.

Beachte die [Flash Community License](https://huggingface.co/ACE-Music/ACE-Music-V1-Flash/blob/main/LICENSE) und die jeweiligen Bedingungen für [ACE-Step](https://huggingface.co/ACE-Music/Ace-Step1.5), [YuE2](https://huggingface.co/m-a-p/YuE2-3B) und die [Zusatzmodelle](https://github.com/ACE-Music/ACE-Music-V1-Flash/blob/v0.4.3/docs/catalog/models.md).

## Soundeffekte

Öffne **Effekte → Modelle** und installiere ein Modell von Stable Audio 3. Die Effekte erzeugst du lokal und unabhängig von ACE Music. **Small SFX** ist auf Geräusche spezialisiert. **Medium** ist ein größeres Modell für verschiedene Arten von Audio. Auf Grafikkarten mit 8 GB VRAM nutzt **Medium · F16** den Speichersparmodus.

| Modell | Download | Empfohlener VRAM gesamt | Freier VRAM für automatischen GPU-Start |
| --- | ---: | ---: | ---: |
| Small SFX · Q8 | 1,68 GB | 3 GiB | 2 GiB |
| Small SFX · F16 | 2,36 GB | 4 GiB | 2,5 GiB |
| Medium · Q8 | 3,58 GB | 6 GiB | 4 GiB |
| Medium · F16 | 5,83 GB | 8 GiB | 5,75 GiB |

Die optionale Installation lädt [audio.cpp](https://github.com/0xShug0/audio.cpp) nach `runtime/sfx/` und das ausgewählte [GGUF-Modell](https://huggingface.co/audio-cpp/audio.cpp-gguf) nach `models/sfx/`. Du kannst Downloads pausieren und fortsetzen. NeuStimme prüft vor der Freigabe die SHA-256-Prüfsummen. Beachte die [Stable-Audio-Lizenz](https://stability.ai/license) und die [Gemma-Nutzungsbedingungen](https://ai.google.dev/gemma/terms) für den Textencoder.

1. Passe eine der sechs englischen Vorlagen an oder beschreibe ein Geräusch, seine Umgebung und die Entfernung. Probiere etwa `Slow footsteps on wet gravel, close to the microphone, light rain in the distance.`
2. Wähle 1–120 Sekunden und 4, 8 oder 16 Schritte. Starte mit **Mittel** (8 Schritte). Lass den Seed für eine neue Variante leer oder gib zum Vergleichen eine feste Zahl ein. Bei gleichmäßigen Geräuschen wie Regen kannst du die Loop-Option aktivieren, um das Ende in den Anfang zu überblenden.
3. Unter Windows x64 und Linux x86-64 prüft NeuStimme im Modus **Automatisch** vor jedem Auftrag den freien Grafikspeicher. Erreicht eine dedizierte Vulkan-GPU den Wert in der letzten Spalte, nutzt NeuStimme diese GPU. Andernfalls läuft dein gewähltes Modell auf der CPU. Du kannst Vulkan oder CPU auch direkt wählen.
4. Erzeuge den Effekt. Im **Verlauf** kannst du ihn als Stereo-WAV mit 44,1 kHz und 16 Bit herunterladen oder **Zum Studio hinzufügen** wählen. Auf der Spur **Soundeffekte** lösen Hintergrundgeräusche keine automatische Musikabsenkung aus.

### Ebenen & 3D-Klang

Unter **Effekte → Ebenen & 3D-Klang** kombinierst du auf Windows und Linux bis zu sechs Geräusche zu einer 1–120 Sekunden langen Klangkulisse. Wähle Effekte aus dem Verlauf oder probiere **Gewitter**, **Wald bei Nacht** oder **Meeresküste**. Die Vorlagen verwenden passende Aufnahmen erneut. **Erzeugen & mischen** stellt neue Geräusche in die lokale Warteschlange. Vorhandene Aufnahmen mischt der Browser ohne Modell.

Lege für jede Ebene Startzeit, Lautstärke und Bewegung fest. **Loop** variiert die Lautstärke gleichmäßiger Geräusche leicht. **Zufällige Abstände** wiederholt etwa Donnerschläge mit wechselnden Pausen und Lautstärken. Leere den Seed für ein neues Muster. Probiere **Rund um dich** mit Kopfhörern für binauralen Raumklang. **Originalstereo** behält die beiden Kanäle der Aufnahme bei.

Höre den Mix an, lade ihn als Stereo-WAV herunter, speichere ihn im Verlauf oder übernimm ihn als einen Clip ins Studio. Beim Wiederverwenden im selben Browser kannst du die Ebenen erneut bearbeiten, solange die Einstellungen und Originalaufnahmen verfügbar sind. Sonst öffnet sich die gespeicherte WAV als einzelne Ebene.

## Studio

Das Studio läuft unter Windows und Linux lokal im Browser. Pro Projekt kannst du bis zu 12 Spuren und 120 Clips auf einer bis zu 30 Minuten langen Zeitleiste mischen.

1. Wähle im **Verlauf** bei einer Sprachaufnahme, einem Dialog, einem Song oder einem Soundeffekt **Zum Studio hinzufügen**. Ziehe weitere Clips oder einzelne Songspuren aus **Aufnahmen** auf die Zeitleiste oder hänge sie mit **+** an.
2. Ziehe einen Clip zum Verschieben oder seine Ränder zum Kürzen. Klicke auf die Zeitskala und drücke **S**, um den ausgewählten Clip dort zu teilen. Für eine Überblendung lass zwei Clips überlappen, blende den ersten aus und den zweiten ein.
3. Lege den gesprochenen Text auf eine Spur vom Typ **Sprache** und die Hintergrundmusik auf eine Spur vom Typ **Musik**. **Musik bei Sprache absenken** ist voreingestellt. Klicke auf den Spurnamen, um Typ, Klang oder Stereobalance zu ändern.
4. Gib dem Projekt einen Namen und drücke **Strg+S**, bevor du den Tab schließt. Unter **Projekte** kannst du es wieder öffnen oder eine Kopie speichern.
5. Über **Exportieren** erhältst du den Stereomix mit 48 kHz als WAV, FLAC (je 16 Bit) oder MP3. Spurlautstärke, Stummschaltung und Solo gelten auch für den Export. Die Wiedergabelautstärke beeinflusst nur die Vorschau. Unter Windows installiert das Setup libsndfile über SoundFile. Unter Linux benötigt der MP3-Export libsndfile mit MP3-Encoder.

Im Exportdialog kannst du **Automatisches Mastering** für den fertigen Mix aktivieren. Die Vorschau und deine Spuren bleiben unverändert.

Gespeicherte Projekte in `data/projects/` verweisen auf die Originale in `data/clips/`. Um eine Aufnahme im Verlauf zu löschen, entferne sie und ihre Einzelspuren zuerst aus allen Projekten und speichere die Änderungen. Beim Löschen eines Projekts bleiben die Aufnahmen erhalten.

## Abschrift mit Whisper

Ziehe unter **Stimme hinzufügen** die Ränder der Wellenform auf den gewünschten Ausschnitt (1–60 Sekunden). Vorschau, **Mit Whisper transkribieren** und Speichern verwenden genau diesen Ausschnitt. Über **Stimmen → Bearbeiten** kannst du Name und Abschrift korrigieren oder die Referenz ersetzen. Wenn sich der Ton oder die Abschrift ändert, erstellt das Studio das Stimmprofil bei der nächsten Nutzung neu. Die Sprache wird automatisch erkannt. Bei kurzen Aufnahmen kannst du Deutsch oder Englisch vorgeben. Prüfe und korrigiere den Text vor dem Speichern. Du kannst ihn auch selbst eingeben.

- **Windows x64** lädt beim ersten Einsatz das fertige [CPU-Paket von whisper.cpp 1.8.2](https://github.com/ggml-org/whisper.cpp/releases/tag/v1.8.2). Ein zusätzlicher Build entfällt.
- **Linux** benötigt `whisper-cli` im PATH. Wenn deine Distribution das Paket anbietet, nutze `sudo apt install whisper.cpp-tools`. Alternativ kannst du die ausführbare Datei mit den benötigten Bibliotheken unter `runtime/whisper/whisper-cli` ablegen.
- Beim ersten Einsatz wird das [mehrsprachige Whisper-Base-Modell Q5_1](https://huggingface.co/ggerganov/whisper.cpp) mit rund 60 MB in `models/` geladen. Die Downloads werden per SHA-256 geprüft. Die Aufnahme bleibt auf dem Rechner. Die Transkription läuft auf der CPU und funktioniert anschließend offline.

Whisper wartet eine laufende Aufnahme ab und hat Vorrang vor neuen Aufträgen. Sind weniger als 2 GiB RAM oder 1 GiB VRAM frei, entlädt NeuStimme das bereitgehaltene S2-Modell vor der Transkription. Sobald Whisper fertig und genug Speicher frei ist, lädt das Studio automatisch dasselbe Modell mit denselben Geräteeinstellungen. Die Abschrift kannst du währenddessen schon verwenden. Mit **Entladen** kannst du ein ausstehendes Nachladen abbrechen.

## Datenschutz und Nutzungsbedingungen

Der Server ist nur auf diesem Computer erreichbar. Andere lokale Benutzer könnten ebenfalls Zugriff haben. Es gibt keine Anmeldung. Gib den Dienst daher nicht im Netzwerk frei. Wenn eine schreibgeschützte Vorschau HTTP 403 meldet, nutze den Browser **auf dem Rechner mit NeuStimme**. Für ein Backup kopiere bei gestopptem Server den Ordner `data/`. Stimmen, Abschriften und Ausgaben liegen dort unverschlüsselt. Die Berechnung läuft lokal. Für die Installation weiterer Modelle und Werkzeuge brauchst du eine Internetverbindung.

Das Repository enthält das Studio und die Installationsskripte. Das Setup lädt Engine und Modell separat. Beachte die [Fish Audio Research License](FISH-AUDIO-LICENSE.md), den [Hinweis](Notice.txt) und die [Originalbedingungen](https://huggingface.co/fishaudio/s2-pro/blob/main/LICENSE.md). Für kommerzielle Nutzung der Fish-Audio-Materialien ist eine separate schriftliche Erlaubnis von Fish Audio erforderlich. Für weitere Abhängigkeiten gelten deren eigene Lizenzen.
