"""Record the ApproveGate demo: real UI + live testnet + explorer verification.
Run with the reel-venv python (playwright installed). Server must be running."""
import asyncio, sys
from playwright.async_api import async_playwright

URL = "http://localhost:4317"
CAP_JS = """(text) => {
  let el = document.getElementById('democap');
  if (!el) { el = document.createElement('div'); el.id = 'democap';
    el.style.cssText = 'position:fixed;left:0;right:0;bottom:0;background:rgba(28,25,23,.93);' +
      'color:#faf7f2;font:600 21px Georgia,serif;text-align:center;padding:16px 24px;z-index:9999';
    document.body.appendChild(el); }
  el.textContent = text;
}"""

async def main():
    async with async_playwright() as pw:
        browser = await pw.chromium.launch()
        ctx = await browser.new_context(
            viewport={"width": 1280, "height": 800},
            record_video_dir="demo/video", record_video_size={"width": 1280, "height": 800})
        page = await ctx.new_page()
        await page.goto(URL)
        await page.wait_for_selector(".card")
        await page.evaluate(CAP_JS, "Agents propose payments. Only you sign.")
        await page.wait_for_timeout(4500)
        await page.mouse.wheel(0, 350); await page.wait_for_timeout(2500)
        await page.mouse.wheel(0, -350); await page.wait_for_timeout(1500)

        await page.evaluate(CAP_JS, "Approve: payment + approval receipt land in one transaction")
        await page.click('[data-id="api-credits"] .approve')
        await page.wait_for_selector('[data-id="api-credits"] .b-executed', timeout=60000)
        await page.wait_for_timeout(3500)

        await page.evaluate(CAP_JS, "Reject: no payment signs — the refusal itself is recorded on-chain")
        await page.click('[data-id="dataset-license"] .reject')
        await page.wait_for_selector('[data-id="dataset-license"] .b-rejected', timeout=60000)
        await page.wait_for_timeout(3500)

        await page.evaluate(CAP_JS, "400 XLM against a 25 XLM cap: blocked at signing time")
        await page.click('[data-id="gpu-burst"] .approve')
        await page.wait_for_selector('[data-id="gpu-burst"] .b-blocked', timeout=60000)
        await page.wait_for_timeout(4000)

        await page.evaluate(CAP_JS, "Every decision in the audit log — and verifiable on-chain")
        await page.mouse.wheel(0, 500); await page.wait_for_timeout(3500)

        href = await page.get_attribute('[data-id="api-credits"] .decision a', "href")
        txhash = href.rstrip("/").split("/")[-1]
        print("tx:", txhash)
        # Horizon is the canonical read-back; stellar.expert mirrors the same data.
        await page.goto(f"{URL}/verify/{txhash}")
        await page.wait_for_timeout(6000)
        await page.evaluate(CAP_JS, "Verify on Horizon: payment + manageData receipt, same transaction")
        await page.mouse.wheel(0, 600); await page.wait_for_timeout(5000)
        await page.mouse.wheel(0, 600); await page.wait_for_timeout(4000)

        await page.goto(URL)
        await page.wait_for_selector(".card")
        await page.evaluate(CAP_JS, "ApproveGate — the owner stays the signer")
        await page.wait_for_timeout(4000)
        await ctx.close(); await browser.close()
        print("recorded")

asyncio.run(main())
