# Records assets/replay.gif from a real run of replay.js, with https://github.com/charmbracelet/vhs
# From the repository root, with node and git on PATH:  vhs examples/metered-billing/demo.tape
Output assets/replay.gif
Set Shell bash
Set FontSize 17
Set Width 1080
Set Height 640
Set Padding 24
Set Theme "GitHub Dark"
Set TypingSpeed 35ms
Set Framerate 12
Type "node examples/metered-billing/replay.js"
Enter
Wait+Screen@90s /fail when run on the blocked code/
Sleep 8s
