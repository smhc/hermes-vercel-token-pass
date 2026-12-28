"""Vercel Token Pass — plugin package entry point.

The plugin has no agent-side tools or hooks: its UI lives in
``desktop/plugin.js`` (status-bar chip + page) and its data endpoint in
``dashboard/plugin_api.py``.
"""

from hermes_sdk import Plugin

plugin = Plugin()
