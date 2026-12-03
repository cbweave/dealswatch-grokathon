import { test } from "node:test";
import assert from "node:assert/strict";
import { searchTermsFromUrl } from "../src/urlterms.ts";

test("product name from retailer links", () => {
  assert.equal(searchTermsFromUrl("https://www.amazon.com/Logitech-Superlight-Lightspeed-Wireless-Gaming/dp/B09NBWQDYG/ref=sr_1_1"), "Logitech Superlight Lightspeed Wireless Gaming");
  assert.equal(searchTermsFromUrl("https://www.walmart.com/ip/Keychron-K2-HE-Wireless-Magnetic-Keyboard/123456789"), "Keychron K2 HE Wireless Magnetic");
  assert.equal(searchTermsFromUrl("https://www.newegg.com/razer-viper-v3-pro-rz01-05120100-r3u1/p/N82E16826153344"), "razer viper v3 pro rz01");
  assert.equal(searchTermsFromUrl("https://www.bestbuy.com/site/sony-wh-1000xm5-wireless-noise-canceling-headphones-black/6505727.p?skuId=6505727"), "sony wh 1000xm5 wireless noise");
  assert.equal(searchTermsFromUrl("https://example.com/item/12345"), null);
  assert.equal(searchTermsFromUrl("not a url"), null);
});
