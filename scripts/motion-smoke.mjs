import assert from 'node:assert/strict';

export async function checkMotion(page) {
  await page.setViewportSize({width:1050,height:680});
  await page.emulateMedia({reducedMotion:'no-preference'});
  const mode = expected => page.waitForFunction(
    value=>document.body.dataset.motion===value,expected
  );
  const choose = async (value,smooth) => {
    await page.click('#open-settings');
    assert.ok(await page.locator('#settings-modal').evaluate(el=>el.scrollHeight<=el.clientHeight+1));
    await page.selectOption('#setting-motion',value);
    await page.setChecked('#setting-smooth-scroll',smooth);
    await page.click('#settings-save');
    await mode(value);
    assert.equal(await page.evaluate(()=>document.body.classList.contains('smooth-scroll')),smooth);
  };
  await mode('standard');
  assert.equal(await page.getAttribute('#immersion','aria-pressed'),'false');
  await choose('expressive',false);
  // Pause only the decorative copy. This keeps the test independent of the
  // speed of the Windows runner and proves navigation never awaits its finish.
  await page.evaluate(()=>{
    new MutationObserver(()=>{
      const layer = document.querySelector('.book-flight');
      if (layer) for (const effect of layer.getAnimations({subtree:true})) effect.pause();
    }).observe(document.body,{childList:true});
  });
  await page.click('#open-library');
  await page.waitForSelector('.book-flight');
  assert.ok(await page.locator('.book-flight').evaluate(el=>el.inert && getComputedStyle(el).pointerEvents==='none'));
  await page.emulateMedia({reducedMotion:'reduce'});
  await mode('off');
  assert.equal(await page.locator('.floating-cover').count(),0);
  await page.emulateMedia({reducedMotion:'no-preference'});
  await mode('expressive');
  await page.click('button[data-layout=list]');
  await page.click('button[data-layout=grid]');
  await page.click('[data-open="demo-book-1"]');
  await page.waitForSelector('.book-flight');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.floating-cover').count(),0);
  assert.deepEqual(await page.evaluate(()=>window.reads),['demo-book-0','demo-book-1']);
  assert.equal(await page.evaluate(()=>window.saved.settings.motion),'expressive');
  await choose('minimal',false);
  await page.click('#open-library');
  await page.waitForSelector('#catalog-return');
  assert.equal(await page.locator('.book-flight').count(),0);
  await page.click('#catalog-return');
  await choose('off',true);
  await page.click('#open-library');
  await page.waitForSelector('#catalog-return');
  assert.equal(await page.evaluate(()=>document.getAnimations().length),0);
  await page.click('#catalog-return');
  await choose('standard',true);
  await page.click('#reader-viewport');
  await page.locator('#reader-viewport').evaluate(el=>el.scrollTo({top:625,behavior:'instant'}));
  const place = () => page.locator('#reader-viewport').evaluate(el=>{
    const rect = el.querySelector('p').getBoundingClientRect();
    return [el.scrollTop,el.clientWidth,el.clientHeight,rect.top,rect.width];
  });
  const before = await place();
  assert.ok(before[0]>0);
  await page.keyboard.press('F9');
  await page.waitForFunction(()=>document.body.classList.contains('immersed'));
  assert.deepEqual(await place(),before);
  await page.mouse.move(1,150);
  await page.waitForFunction(()=>!document.body.classList.contains('immersed'));
  assert.deepEqual(await place(),before);
  await page.keyboard.press('F9');
  assert.equal(await page.getAttribute('#immersion','aria-pressed'),'false');
  await page.close();
  console.log('PASS four motion levels, interrupted transitions, reduced motion and F9 without text reflow');
}
