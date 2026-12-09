local fennel_ls = {}

local formatter = vim.fn.expand("~/dev/eca-nvim/scripts/fennel-extras")

local function format_fennel(client, bufnr)
  local filename = vim.api.nvim_buf_get_name(bufnr)
  if filename == "" then
    return
  end

  local root = client.config.root_dir or vim.fn.getcwd()
  vim.api.nvim_buf_call(bufnr, function()
    vim.cmd("update")
  end)

  local command = table.concat({
    "cd",
    vim.fn.shellescape(root),
    "&&",
    vim.fn.shellescape(formatter),
    "format",
    "--write",
    vim.fn.shellescape(filename),
  }, " ")

  local output = vim.fn.system(command)
  local status = vim.v.shell_error

  if status ~= 0 then
    vim.notify(output, vim.log.levels.ERROR, { title = "Fennel formatter" })
    return
  end

  vim.api.nvim_buf_call(bufnr, function()
    vim.cmd("edit")
  end)
end

fennel_ls.setup = function(opts)
  local on_attach = opts.on_attach

  opts.on_attach = function(client, bufnr)
    on_attach(client, bufnr)

    vim.keymap.set("n", "<leader>ff", function()
      format_fennel(client, bufnr)
    end, {
      buffer = bufnr,
      silent = true,
      desc = "Format Fennel buffer with fennel-extras",
    })
  end
end

return fennel_ls
