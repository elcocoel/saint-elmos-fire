# Fire's notification server

When a chat finishes or needs the person, their computer can tell their iPhone or iPad. Only Apple can reach a phone
with Fire closed, and Apple answers only to Fire's own key. This small program holds that key and nothing else.

- **It receives** the phone's Apple address, a random number, and `finished` or `needs-you`. No words, no names.
- **It sends** "Finished" or "Needs you", to Fire's app only. After four hours Apple drops what it couldn't deliver.
- **It keeps** nothing. No database, no queue, no stored object, and Cloudflare's logs for it are off
  (`wrangler.jsonc`). Cloudflare itself sees the sender's internet address, as the host of any site does.
- **It is limited** to about 30 a minute for one sender and 6 a minute for one phone. At the free plan's daily limit
  it stops until the next day; computers don't try again in a loop.

What is sent at all is decided on the person's computer, before anything reaches this: `engine/fire_engine/phone_notify.py`.

```sh
node --test services/notify/test/worker.test.mjs     # against a made-up Apple and a made-up key
```
