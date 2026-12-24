# Security policy

## Report a vulnerability

Use private reporting on GitHub: **Security → Report a vulnerability** in
[this repository](https://github.com/imoonkey/yaco/security/advisories/new). Do not open a
public issue. Name the version (`npm ls -g yaco-cli yaco-app`), the steps, and what an attacker gets.

Fixes go into the newest release only. The advisory is published after the fixed version.

## What to expect

The app has no login: each device that can reach its port can use it. Keep it on your own
computer or in a private network. The rest of the model is in
[doc/main/app/security.md](doc/main/app/security.md).
