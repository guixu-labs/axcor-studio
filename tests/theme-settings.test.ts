import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultTheme, migrateLegacyThemeId, themes, normalizeTypography } from '../src/renderer/settings';

const REQUIRED_TOKENS = [
  'surface-0',
  'surface-1',
  'surface-2',
  'surface-3',
  'border',
  'text',
  'muted',
  'accent',
  'accent-soft',
];
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

test('Axcor dark and light themes retain the eleven existing choices', () => {
  assert.equal(themes.length, 13);
  assert.equal(themes.filter(theme => theme.group === 'light').length, 6);
  assert.equal(themes.filter(theme => theme.group === 'dark').length, 7);
  assert.deepEqual(
    themes.map(theme => theme.id),
    [
      'axcor-light',
      'github-light',
      'vscode-light',
      'one-light',
      'cappuccino-latte',
      'solarized-light',
      'axcor-dark',
      'github-dark',
      'vscode-dark',
      'one-dark-pro',
      'dracula',
      'cappuccino-mocha',
      'solarized-dark',
    ],
  );
});

test('every theme declares the full token set with valid colors', () => {
  for (const theme of themes) {
    for (const key of REQUIRED_TOKENS) {
      assert.match(theme.tokens[key] ?? '', HEX_COLOR, `${theme.id} is missing a valid ${key}`);
    }
    assert.equal(theme.colorScheme, theme.group);
  }
});

test('theme ids are unique and the default theme exists', () => {
  assert.equal(defaultTheme.id, 'axcor-dark');
  assert.equal(defaultTheme.tokens['surface-1'], '#151619');
  assert.equal(new Set(themes.map(theme => theme.id)).size, themes.length);
  assert.ok(themes.some(theme => theme.id === 'github-dark'));
});

test('legacy one-dark ids migrate to one-dark-pro', () => {
  assert.equal(migrateLegacyThemeId('one-dark'), 'one-dark-pro');
  assert.equal(migrateLegacyThemeId('github-dark'), 'github-dark');
});

test('migrates old workbench scales to body pixels without changing editor preferences', () => {
  for (const [scale, size] of [
    [90, 11],
    [100, 12],
    [110, 13],
    [120, 14],
  ]) {
    assert.deepEqual(normalizeTypography({ scale, editorSize: 17, editorFont: 'arial' }, 'system'), {
      interfaceFont: 'system',
      interfaceSize: (size * 14) / 12,
      version: 2,
      editorFont: 'arial',
      editorSize: 17,
    });
  }
  assert.equal(normalizeTypography({ interfaceSize: 15, scale: 120 }, 'system').interfaceSize, 17.5);
  for (const interfaceSize of [9, 12.5, 19]) {
    assert.equal(normalizeTypography({ interfaceSize }, 'system').interfaceSize, 14);
  }
});

test('migrates every old size exactly once and preserves new body sizes', () => {
  for (let size = 10; size <= 18; size++) {
    const migrated = normalizeTypography({ interfaceSize: size }, 'arial');
    assert.equal(migrated.interfaceSize, (size * 14) / 12);
    assert.deepEqual(normalizeTypography(JSON.parse(JSON.stringify(migrated)), 'system'), migrated);
  }
  for (let size = 10; size <= 21; size++) {
    assert.equal(normalizeTypography({ version: 2, interfaceSize: size }, 'system').interfaceSize, size);
  }
});
