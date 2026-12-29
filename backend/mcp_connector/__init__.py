"""MCP Connector: lets an AI app (Claude, ChatGPT, Gemini...) use this ERP.

store.py    settings, connections, tokens (hashed), rate limits, activity log
oauth.py    OAuth 2.1 server the AI apps sign in through (/api/mcp-auth/*)
erp.py      calls the ERP's own API as the connected user, and cleans replies
tools.py    read-only tools
actions.py  tools that change data: prepare -> approve -> run
protocol.py the MCP endpoint itself (POST /api/mcp)
admin.py    Settings > MCP Connector (/api/mcp-admin/*, Super Admin)
"""
