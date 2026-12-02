-- VS Code style project find/replace, shown by Herdr's Find mod (herdr-mods/find).
-- This side writes a small request file that says which Neovim is asking and what
-- to look for, then asks Herdr to open the mod. The mod runs the search and talks
-- back to this Neovim through its server address (v:servername).
local M = {}

-- The mod reads the same path.
local REQUEST = vim.fs.joinpath(vim.uv.os_homedir(), ".local", "state", "herdr-find", "request.json")

-- Folder to search, like a VS Code workspace: the explorer's root if it is
-- open, else the current file's git repo, else Neovim's cwd.
local function project_root()
  local explorer = Snacks.picker.get({ source = "explorer" })[1]
  if explorer then
    return explorer:cwd()
  end
  local file = vim.api.nvim_buf_get_name(0)
  return (file ~= "" and vim.fs.root(file, ".git")) or vim.fn.getcwd()
end

local function selected_text()
  local mode = vim.fn.mode()
  if mode == "v" or mode == "V" or mode == "\22" then
    local lines = vim.fn.getregion(vim.fn.getpos("v"), vim.fn.getpos("."), { type = mode })
    vim.api.nvim_feedkeys(vim.keycode("<Esc>"), "nx", false)
    return lines[1] or ""
  end
  return vim.fn.expand("<cword>")
end

-- The current buffer's file, or nil for a buffer that is not a file on disk.
local function current_file()
  local file = vim.api.nvim_buf_get_name(0)
  if file == "" or vim.bo.buftype ~= "" then
    return nil
  end
  return vim.fs.normalize(file)
end

-- input: "search" or "replace", the box to put the cursor in.
function M.open(input)
  -- Only the program is checked, not Herdr's terminal variables: inside tmux
  -- those are missing or stale. If Herdr is not running, the call below says so.
  if vim.fn.executable("herdr-app") == 0 then
    vim.notify("Find and replace runs in Herdr, and herdr-app is not on your PATH.", vim.log.levels.WARN)
    return
  end
  local folder = vim.fs.dirname(REQUEST)
  vim.fn.mkdir(folder, "p")
  local file = current_file()
  -- The mod searches files on disk. Unsaved edits are not there yet, so send
  -- a copy of the buffer's text for the "This file" scope to read.
  local unsaved_copy
  if file and vim.bo.modified then
    unsaved_copy = vim.fs.joinpath(folder, "unsaved-buffer.txt")
    vim.fn.writefile(vim.api.nvim_buf_get_lines(0, 0, -1, false), unsaved_copy)
  end
  local request = {
    server = vim.v.servername,
    root = vim.fs.normalize(project_root()),
    file = file,
    unsaved_copy = unsaved_copy and vim.fs.normalize(unsaved_copy),
    search = selected_text(),
    input = input,
    at = os.time(),
  }
  vim.fn.writefile({ vim.json.encode(request) }, REQUEST)
  vim.system({ "herdr-app", "do", "mod.open", "--name", "find" }, { text = true }, function(out)
    if out.code ~= 0 then
      vim.schedule(function()
        vim.notify("Herdr could not open Find: " .. vim.trim(out.stdout .. out.stderr), vim.log.levels.ERROR)
      end)
    end
  end)
end

return M
