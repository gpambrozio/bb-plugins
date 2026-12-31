// Every icon name bb's own Icon can draw, read out of bb 0.52.1's app bundle (its `ICON_NAMES`: the icons it
// bundles, then the ones it loads on first use). The SDK types an icon name as a plain string and bb draws its
// generic bolt for a name it does not know, so `app.test.ts` checks the names this plugin uses against this
// list. Read it again from the bundle when the plugin's oldest bb moves.
export const BB_ICON_NAMES_SOURCE = "bb 0.52.1";

export const BB_ICON_NAMES: readonly string[] = [
  "AlertCircle", "AlertTriangle", "Archive", "Bot", "Bug", "Check", "ChevronDown", "ChevronLeft",
  "ChevronRight", "Circle", "CircleCheck", "CircleQuestion", "CircleX", "ClosePluginPane", "CloseThreadPane",
  "Code", "ComputerTerminal01", "Copy", "Download", "Edit", "Filter", "FilterHorizontal", "Folder",
  "FolderExport", "FolderGit", "FolderPlus", "FolderSync", "FolderUnknown", "Folder02", "Home", "Info",
  "ListTodo", "Loading", "MessageQuestion", "MessageCirclePlus", "MessageSquarePlus", "MessageSquare",
  "MoreHorizontal", "PanelLeft", "Search", "SectionAdd", "SectionMove", "Settings", "SlidersHorizontal",
  "Spinner", "Target", "Terminal", "Toolbox", "ToolCase", "Trash2", "Unavailable", "UserRoundPlus",
  "Workflow", "X", "Zap", "AiBrain01", "AiBrowser", "AiContentGenerator01", "AlignLeft", "AppWindow",
  "ArchiveRestore", "ArrowDown", "ArrowLeft", "ArrowRight", "ArrowReloadHorizontal", "ArrowUp", "ArrowUpDown",
  "ArrowTurnBackward", "ArrowTurnForward", "ArrowUpRight", "Beaker", "BellDot", "Browser", "Brain",
  "Calendar", "CalendarCheckOut02", "ChartColumn", "ChevronUp", "ChevronsDown", "ChevronsUp", "ChildThread",
  "CircleArrowShrink", "Clean", "Clock", "ClockArrowUp", "ClockArrowDown", "Cloud", "CloudOff",
  "ComputerCloud", "Coffee", "Columns2", "CornerDownLeft", "CornerDownRight", "DiffAdded", "DiffConflict",
  "DiffModified", "DiffRemoved", "DiffRenamed", "Discord", "DiscordLogo", "DateTime", "Github", "GithubLogo",
  "DragDropHorizontal", "DragDropVertical", "EditFile", "ElectricPlugs", "Eye", "EyeOff", "Explore",
  "ExternalLink", "FileDiff", "File", "FileAttachment", "FileQuestion", "FileText", "FolderOpen",
  "FolderEdit", "FolderMinus", "FolderSearch", "Fork", "GitBranch", "GitMerge", "GitPullRequest",
  "GitPullRequestArrow", "GitPullRequestClosed", "GitPullRequestDraft", "Globe", "GridView", "Infinity",
  "Keyboard", "Laptop", "Layers", "LayoutList", "Limitation", "Link", "ListEnd", "ListView", "Lock", "Mail",
  "MailOpen", "Maximize2", "Megaphone02", "Mic", "Minus", "Minimize2", "MoveTo", "NewTab", "News01",
  "PackageReceive", "Palette", "PanelBottom", "PanelRight", "Paperclip", "Pause", "Pin", "PinOff", "Play",
  "Plug02", "Plus", "Puzzle", "Repeat", "RotateCcw", "Rows2", "SecurityCheck", "Sent", "SideChat",
  "Smartphone", "Sort", "SortingAZ02", "SortingZA01", "SortingOneNine", "SortingNineOne", "Space", "Sparkles",
  "Square", "SquareUnlock02", "Star", "TextWrap", "TimeSchedule", "UserRound", "ZoomIn", "ZoomOut",
];
