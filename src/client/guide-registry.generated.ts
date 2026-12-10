export type GuideEntry = { name: string; title: string; description: string; url: string; version: string };

export const GUIDES: GuideEntry[] = [
  {
    "name": "bubbletea",
    "title": "making your first TUI with Bubble Tea",
    "description": "a todo app in your terminal using Go and Bubble Tea",
    "url": "/guides/bubbletea",
    "version": "542a910d"
  },
  {
    "name": "ideas",
    "title": "Ideas",
    "description": "30 terminal app ideas, from a few hours to a big project",
    "url": "/guides/ideas",
    "version": "0dd0f3c5"
  },
  {
    "name": "kovid",
    "title": "Notes from Kovid Goyal",
    "description": "advice and project ideas for tty makers from the author of kitty",
    "url": "/guides/kovid",
    "version": "263cfa67"
  },
  {
    "name": "opentui",
    "title": "making your first TUI with opentui",
    "description": "a todo app in your terminal using react, bun and opentui",
    "url": "/guides/opentui",
    "version": "f5752565"
  },
  {
    "name": "start",
    "title": "Start here",
    "description": "from zero to your first ship, step by step",
    "url": "/guides/start",
    "version": "9a678840"
  }
];
