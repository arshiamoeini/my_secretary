@echo off
rem My Secretary launcher (double-click). Same target as the Start Menu shortcut.
rem Args: console (default) | panel | doctor | report
node "%~dp0launch.mjs" %*
