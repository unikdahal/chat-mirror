// Answers load lazily as they near the viewport (src/client/turns.js): walk down the page
// until every answer is in, so tools that inspect widgets see all of them.
export async function loadAllAnswers(page) {
  for (let i = 0; i < 300; i++) {
    const left = await page.evaluate(() => {
      const t = document.querySelector('.cm-turn[data-chunk]:has(> .cm-answer:is([data-pending], [data-partial]))');
      t?.scrollIntoView();
      return !!t;
    });
    if (!left) break;
    await page.waitForTimeout(100);
  }
  await page.evaluate(() => scrollTo(0, 0));
}
