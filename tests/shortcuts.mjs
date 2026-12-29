import assert from 'node:assert/strict'
import { ariaShortcut, defaults, eventBinding, sameShortcuts, shortcutError, shortcutLabel } from '../src/shortcuts.ts'

assert.deepEqual(Object.keys(defaults), ['run', 'selection', 'capture', 'toggle'])
assert.equal(eventBinding({ key: '∂', code: 'KeyD', altKey: true }), defaults.selection)
assert.equal(eventBinding({ key: 'Î', code: 'KeyD', altKey: true, shiftKey: true }), defaults.toggle)
assert.equal(eventBinding({ key: 'Enter', metaKey: true }), defaults.run)
assert.equal(eventBinding({ key: 'Enter', isComposing: true }), '')
assert.equal(eventBinding({ key: 'Enter', keyCode: 229 }), '')
assert.equal(eventBinding({ key: 'Meta', code: 'MetaLeft', metaKey: true }), '')
assert.equal(eventBinding({ key: 'Enter', shiftKey: true }), 'Shift+Enter')
assert.equal(shortcutLabel('Control+Alt+Shift+Meta+KeyZ'), '⌃⌥⇧⌘ Z')
assert.equal(ariaShortcut('Alt+Shift+KeyD'), 'Alt+Shift+D')
assert.equal(ariaShortcut(''), undefined)
assert.equal(shortcutLabel('Meta+Comma'), '⌘ ,')
assert.ok(sameShortcuts({}, defaults))
assert.ok(!sameShortcuts({}, { capture: '' }))
for (const [id, binding] of Object.entries(defaults)) {
  assert.equal(shortcutError(id, binding, defaults), undefined)
  assert.equal(shortcutError(id, '', defaults), undefined)
}
for (const binding of ['Meta+KeyC', 'KeyA', 'Shift+KeyB', 'Meta+Enter', 'Alt+KeyS', 'Enter', 'F21']) {
  assert.ok(shortcutError('toggle', binding, defaults))
}
assert.equal(shortcutError('run', 'Meta+Digit4', defaults), undefined)
assert.equal(shortcutError('run', 'Meta+Comma', defaults), undefined)
assert.equal(shortcutError('run', 'Enter', defaults), undefined)
assert.equal(shortcutError('toggle', 'F5', defaults), undefined)
console.log('PASS keyboard layout, modifiers, IME, accessible labels, conflicts and disabled shortcuts')
