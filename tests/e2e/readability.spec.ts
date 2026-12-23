import { test, expect } from '@playwright/test';
import type { Locator } from 'playwright';
import { launchWorkbench, workbenchPage } from './launch';

function luminance(color: string) {
  const linear = color
    .match(/[\d.]+/g)!
    .slice(0, 3)
    .map(n => {
      const value = Number(n) / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

async function contrast(locator: Locator, minimum: number, property: 'color' | 'outlineColor' = 'color') {
  const [foreground, background] = await locator.evaluate((element, key) => {
    let surface = element;
    while (getComputedStyle(surface).backgroundColor === 'rgba(0, 0, 0, 0)' && surface.parentElement) {
      surface = surface.parentElement;
    }
    return [getComputedStyle(element)[key], getComputedStyle(surface).backgroundColor];
  }, property);
  const a = luminance(foreground);
  const b = luminance(background);
  expect((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05), locator + ' ' + property).toBeGreaterThanOrEqual(minimum);
}

for (const theme of ['Axcor Dark', 'Axcor Light']) {
  test(theme + ' keeps navigation and appearance settings readable with keyboard focus', async () => {
    const app = await launchWorkbench({
      args: ['--no-sandbox', '--user-data-dir=' + test.info().outputPath('profile')],
    });
    try {
      const page = await workbenchPage(app);
      const win = await app.browserWindow(page);
      await win.evaluate(w => w.setContentSize(1280, 800));
      const rail = page.locator('.navigation-rail');
      const settings = rail.locator('.rail-settings');
      const modal = page.getByRole('dialog', { name: '设置' });
      const trigger = modal.getByLabel('主题', { exact: true });
      const size = modal.getByLabel('界面字号');
      const press = (key: string) => page.keyboard.press(key);
      await rail.getByRole('button', { name: '首页' }).click();
      await settings.click();
      await trigger.click();
      await page.getByRole('option', { name: theme }).click();
      await press('Escape');
      const mode = page.getByRole('switch', { name: '深色模式' });
      const dark = theme === 'Axcor Dark';
      await expect(mode).toHaveAttribute('aria-checked', String(dark));
      await mode.click();
      await expect(page.locator('.app-shell')).toHaveAttribute('data-theme', dark ? 'axcor-light' : 'axcor-dark');
      await mode.press('Space');
      await expect(mode).toHaveAttribute('aria-checked', String(dark));
      await expect(modal).toBeHidden();
      await page.mouse.move(1, 1);
      const active = rail.locator('.rail-item.active');
      await active.focus();
      await press('Tab');
      await expect(rail.locator('.rail-item').nth(1)).toBeFocused();
      await press('Shift+Tab');
      await expect(active).toHaveCSS('outline-style', 'solid');
      // Contrast describes the settled palette, not an intermediate theme transition.
      await rail.evaluate(async nav => {
        const transitions = nav.getAnimations({ subtree: true }).filter(a => a instanceof CSSTransition);
        await Promise.allSettled(transitions.map(a => a.finished));
      });
      await contrast(active, 3, 'outlineColor');
      await contrast(active.locator('svg'), 3);
      await contrast(active, 4.5);
      await contrast(rail.locator('small').first(), 4.5);
      await contrast(rail.locator('.rail-item').nth(1), 4.5);
      await settings.focus();
      await press('Enter');
      await expect(modal.locator('.modal-close')).toBeFocused();
      await press('Tab');
      await press('Tab');
      const selected = modal.locator('.settings-nav-item.active');
      await expect(selected).toBeFocused();
      await expect(selected).toHaveCSS('outline-style', 'solid');
      await contrast(selected, 3, 'outlineColor');
      await contrast(modal.locator('.settings-field-title').first(), 4.5);
      await contrast(modal.locator('.settings-field-description').first(), 4.5);
      await contrast(modal.locator('.modal-close'), 3);
      await trigger.focus();
      await press('ArrowDown');
      await expect(modal.getByRole('option', { name: theme })).toBeFocused();
      await press('Escape');
      await expect(trigger).toBeFocused();
      await expect(size).toHaveValue('14');
      for (const value of ['10', '12', '14', '18', '21']) {
        await size.selectOption(value);
        await expect(modal.locator('.font-sample').first()).toHaveCSS('font-size', value + 'px');
        await expect(modal.locator('.font-sample').last()).toHaveCSS('font-size', '13px');
        const overflows = await modal
          .locator('.settings-field,.font-row,.font-sample,.settings-nav-item')
          .evaluateAll(nodes => nodes.filter(n => n.scrollWidth > n.clientWidth + 1).map(n => n.className));
        expect(overflows).toEqual([]);
      }
      await size.focus();
      await press('Tab');
      await expect(modal.getByLabel('编辑器字体', { exact: true })).toBeFocused();
      await press('Tab');
      await expect(modal.getByLabel('编辑器字号')).toBeFocused();
      await expect(modal.getByLabel('编辑器字号')).toBeInViewport();
      await press('Escape');
      await expect(settings).toBeFocused();
    } finally {
      await app.close();
    }
  });
}
