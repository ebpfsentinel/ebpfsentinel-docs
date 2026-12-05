# Hunting screen

> **Edition: Professional and above** - screens of the [dashboard](../features/enterprise/dashboard.md)

| Screen | Path | Needs | What it does |
|--------|------|-------|--------------|
| Hunting | `/hunting` | licence feature `advanced-analytics`, permission `Hunt` | Puts a typed query to the history store over the window every screen shares, answered as rows or as counts. A refused query is marked under the character it points at. The alerts a hunt found can be opened as a case, the answer saved as a file, and the query kept for the tenant and set to run by itself every few hours; a scheduled hunt that matched lands in `/inbox` |

The query language, its limits and scheduled hunts are on
[Hunting](../features/enterprise/hunting.md).
