"""The browser beside a chat: one real Chromium in the background, one page per chat, shown as a live picture in a tab.

  ``programs.py``  Chromium and the agents' helper (agent-browser): where they are, and fetching them
  ``comes_along.py``  fetches them by itself, before anybody opens a browser
  ``cdp.py``       one connection to Chromium
  ``pages.py``     the browser, and each chat's page: its picture, the person's mouse and keys, pointing
  ``in_page.js``   what is asked of a page itself (what is under a point, what is selected)
  ``routes.py``    the pane's socket, the agents' way in, a picked file

The agent of a chat works on the same page through ``fire_engine/browser_mcp.py``.
"""
