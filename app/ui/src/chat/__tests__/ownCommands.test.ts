import { expect, it } from 'vitest'
import { ownCommand } from '../ownCommands'

it.each([
  ['/resume', { kind: 'history' }],
  [' /resume\n', { kind: 'history' }],
  ['/resume 1234', null],
  ['/rename fix-login', { kind: 'rename', name: 'fix-login' }],
  ['/rename  fix the  login ', { kind: 'rename', name: 'fix-the-login' }],
  ['/rename', null],
  ['/rename 修复', null],
  ['/rename a.b', null],
  ['/renamed x', null],
  ['say /resume', null],
  ['/rename a\nthen go on', null],
])('%j', (text, command) => expect(ownCommand(text)).toEqual(command))
