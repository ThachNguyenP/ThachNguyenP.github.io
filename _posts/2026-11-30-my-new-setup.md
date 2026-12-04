---
layout: post
title:  "209. My new setup (Ghostty, Antidote, Starship, Zed, mise, fzf, bat & Vim)."
date:   2026-11-30 00:15:00 +0700
author: thach
categories: [Coding]
tags: [Cheatsheet, Terminal]
image: assets/images/post_209/dev-setup.png
---
Đổi máy mới, setup lại từ đầu, tiện thì bỏ luôn Oh My Zsh với mấy thứ cồng kềnh. Bộ mới gọn hơn: **Ghostty** làm terminal, **Antidote** quản lý plugin zsh, **Starship** làm prompt, **Zed** làm editor, **mise** quản lý version của Ruby, Node..., cộng thêm **fzf** để tìm file, tìm lệnh cũ và **bat** để xem file có tô màu. Note lại để lần sau đổi máy chỉ việc copy.

Tất cả cài bằng Homebrew, nên nếu máy chưa có thì cài trước:
```sh
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
```

#### 1. Ghostty
Terminal mới, nhanh, native trên macOS.
```sh
brew install --cask ghostty
```
Dùng mặc định là ổn, chưa phải chỉnh gì. Muốn chỉnh thì mở file config bằng `Command (⌘) + ,`, file nằm ở `~/.config/ghostty/config`. Ghostty có sẵn font và icon Nerd Font, nên Starship hiện icon đúng luôn mà không cần cài thêm font.

#### 2. Starship
Prompt nhẹ, tự nhận ra đang đứng trong project gì (git branch, version Ruby, Node...).
```sh
brew install starship
```
Bật trong `.zshrc` bằng dòng `eval "$(starship init zsh)"` (xem file `.zshrc` ở dưới). Cấu hình mặc định là đủ dùng. Nếu muốn chỉnh thì tạo file `~/.config/starship.toml`.

#### 3. Antidote
Thay cho Oh My Zsh. Antidote chỉ làm một việc: đọc danh sách plugin trong `~/.zsh_plugins.txt`, tự clone về và load.
```sh
brew install antidote
```
Lần đầu mở terminal, antidote sẽ clone các plugin về và tạo file `~/.zsh_plugins.zsh` (bản đã "biên dịch" sẵn để load nhanh). Những lần sau chỉ load file này.
```sh
antidote update   # cập nhật tất cả plugin
antidote list     # xem các plugin đang dùng
```
Thêm plugin thì thêm một dòng vào `~/.zsh_plugins.txt` rồi mở terminal mới.

`~/.zsh_plugins.txt`
```sh
# ==================================
# ZSH PLUGINS
# ==================================

# Command suggestions
zsh-users/zsh-autosuggestions

# Additional completions
zsh-users/zsh-completions kind:fpath path:src

# Syntax highlighting
zdharma-continuum/fast-syntax-highlighting kind:defer
```
- `zsh-autosuggestions`: gợi ý lệnh từ history, bấm `→` để nhận.
- `zsh-completions`: thêm completion cho nhiều lệnh. `kind:fpath` nghĩa là chỉ thêm vào `fpath`, nên `compinit` trong `.zshrc` phải chạy **sau** `antidote load`.
- `fast-syntax-highlighting`: tô màu lệnh khi gõ, lệnh sai sẽ đỏ. `kind:defer` để load sau, terminal mở nhanh hơn.

#### 4. .zshrc
`~/.zshrc`
```sh
# now, simply add these two lines in your ~/.zshrc

# source antidote
source $(brew --prefix)/opt/antidote/share/antidote/antidote.zsh

# Load Zsh plugins
antidote load


# ==================================
# ZSH COMPLETION
# ==================================

autoload -Uz compinit
compinit

# ==================================
# STARSHIP PROMPT
# ==================================

eval "$(starship init zsh)"

# Case-insensitive completion
zstyle ':completion:*' matcher-list \
  'm:{a-zA-Z}={A-Za-z}' \
  'r:|[._-]=* r:|=*'

# ADD ALIASES
source ~/.config/zsh/aliases.zsh

# ACTIVE MISE IN SHELL
eval "$(mise activate zsh)"

# INSTALL AND CONFIG FZF + BAT
[ -f ~/.fzf.zsh ] && source ~/.fzf.zsh

# ==========================================
# FZF - File discovery
# ==========================================
# Exclusions live in ~/.config/fd/ignore (gitignore syntax)

export FZF_DEFAULT_COMMAND='fd --type f --hidden'
export FZF_CTRL_T_COMMAND="$FZF_DEFAULT_COMMAND"
export FZF_ALT_C_COMMAND='fd --type d --hidden'

# `**<Tab>` completion (vim **<Tab>, cd **<Tab>) also goes through fd
_fzf_compgen_path() { fd --hidden . "$1"; }
_fzf_compgen_dir()  { fd --type d --hidden . "$1"; }

# ==========================================
# FZF - Global UI
# ==========================================

export FZF_DEFAULT_OPTS='
  --height=100%
  --layout=reverse
  --border=rounded
  --info=inline-right
  --cycle
  --multi
  --scroll-off=5
  --preview-window=right:55%:wrap
  --bind=shift-up:preview-up,shift-down:preview-down
'

# ==========================================
# FZF - CTRL + T
# ==========================================

export FZF_CTRL_T_OPTS="
  --preview 'if [ -d {} ]; then ls -la -- {} ; else bat --theme=OneHalfDark --color=always --decorations=always --style=numbers,changes --line-range=:500 -- {} 2>/dev/null || file -- {}; fi'
  --preview-window=right:55%:wrap
  --bind 'ctrl-/:change-preview-window(down|hidden|right:55%:wrap)'
  --bind 'ctrl-y:execute-silent(echo -n {} | pbcopy)'
"
```
Thứ tự quan trọng: antidote load plugin → `compinit` → starship → aliases → mise → fzf.

#### 5. Aliases
Không dùng Oh My Zsh nữa nhưng vẫn quen tay mấy alias git của nó, nên chép lại những cái hay dùng vào một file riêng.

`~/.config/zsh/aliases.zsh`
```sh

# ==================================
# GIT - CORE
# ==================================
alias g='git'
alias gs='git status -sb'
alias gst='git status'
alias gss='git status --short'
alias ga='git add'
alias gaa='git add --all'
alias gau='git add --update'
alias gapa='git add --patch'

# ==================================
# GIT - COMMIT
# ==================================
alias gc='git commit'
alias gca='git commit --verbose --all'
alias gcam='git commit --all --message'
alias gcmsg='git commit --message'
alias 'gc!'='git commit --amend'
alias gcn='git commit --verbose --no-edit'

# ==================================
# GIT - BRANCH & CHECKOUT
# ==================================
alias gb='git branch'
alias gba='git branch --all'
alias gbd='git branch --delete'
alias gbr='git branch --remotes'
alias gco='git checkout'
alias gcb='git checkout -b'
alias gcB='git checkout -B'
alias gsw='git switch'
alias gswc='git switch --create'
alias gcm='git checkout "$(git symbolic-ref refs/remotes/origin/HEAD 2>/dev/null | sed "s@^refs/remotes/origin/@@")"'

# ==================================
# GIT - PUSH & PULL
# ==================================
alias gp='git push'
alias gpl='git pull'
alias gup='git pull --rebase'
alias gpd='git push --dry-run'
alias gpsup='git push --set-upstream origin "$(git branch --show-current)"'
alias ggpush='git push origin HEAD'
alias ggpull='git pull origin "$(git branch --show-current)"'

# Oh My Zsh compatible functions
ggp() {
  if [[ $# -gt 1 ]]; then
    git push origin "$@"
  else
    git push origin "${1:-$(git branch --show-current)}"
  fi
}

ggl() {
  if [[ $# -gt 1 ]]; then
    git pull origin "$@"
  else
    git pull origin "${1:-$(git branch --show-current)}"
  fi
}

ggpnp() {
  ggl "$@" && ggp "$@"
}

# ==================================
# GIT - FETCH
# ==================================
alias gf='git fetch'
alias gfo='git fetch origin'
alias gfa='git fetch --all --tags --prune'

# ==================================
# GIT - DIFF & LOG
# ==================================
alias gd='git diff'
alias gds='git diff --staged'
alias gdc='git diff --cached'
alias gl='git log --oneline --graph --decorate -15'
alias glog='git log --oneline --decorate --graph --all'
alias glgg='git log --graph'
alias glgga='git log --graph --decorate --all'
alias gsh='git show'
alias gbl='git blame -w'

# ==================================
# GIT - MERGE & REBASE
# ==================================
alias gm='git merge'
alias gma='git merge --abort'
alias grb='git rebase'
alias grbi='git rebase --interactive'
alias grbc='git rebase --continue'
alias grba='git rebase --abort'
alias grbs='git rebase --skip'

# ==================================
# GIT - STASH
# ==================================
alias gsta='git stash push'
alias gstp='git stash pop'
alias gstaa='git stash apply'
alias gstl='git stash list'
alias gstd='git stash drop'
alias gstc='git stash clear'

# ==================================
# GIT - REMOTE & RESET
# ==================================
alias gr='git remote'
alias grv='git remote --verbose'
alias gra='git remote add'
alias grrm='git remote remove'
alias grh='git reset'
alias grhh='git reset --hard'
alias grhs='git reset --soft'
alias grs='git restore'
alias grst='git restore --staged'

# ==================================
# GIT - UTILITIES
# ==================================
alias grt='cd "$(git rev-parse --show-toplevel 2>/dev/null || echo .)"'
alias gclean='git clean --interactive -d'
alias gcp='git cherry-pick'
alias gcpa='git cherry-pick --abort'
alias gcpc='git cherry-pick --continue'

# ==================================
# LISTING
# ==================================
alias ll='ls -lah'
alias la='ls -A'

# ==================================
# VIEWING FILES
# ==================================
# bat instead of cat: colours and line numbers, prints everything like cat
# (no pager). Piped into another command it outputs plain text, like cat.
# Use \cat for the real cat.
alias cat='bat --paging=never'
```

#### 6. Zed
Editor viết bằng Rust, mở rất nhanh.
```sh
brew install --cask zed
```
Dùng mặc định. Để mở project từ terminal bằng lệnh `zed .`, mở command palette `Command (⌘) + Shift (⇧) + P` và chạy `cli: install`.

#### 7. mise
mise (mise-en-place) thay cho rbenv, nvm, asdf... Một công cụ quản lý version cho tất cả: Ruby, Node, Go, Python... Ngoài ra còn quản lý biến môi trường và task của project.
```sh
brew install mise
```
Bật trong `.zshrc` bằng dòng `eval "$(mise activate zsh)"`. Mỗi lần `cd` vào thư mục nào, mise tự đổi sang đúng version mà project đó cần.

**Cài và chọn version**
```sh
mise use ruby@3.4.13        # cài và ghi vào mise.toml của project hiện tại
mise use -g node@lts        # cài và đặt làm mặc định cho cả máy (~/.config/mise/config.toml)
mise install                # clone project về, cài hết các tool mà project cần
```

**File cấu hình `mise.toml`**

Đặt ở thư mục gốc của project, nên commit lên git để cả team dùng cùng version. Ví dụ file của chính blog này:
```toml
[tools]
ruby = "3.4.13"

[tasks]
start = "bundle exec jekyll serve"
```
Có thể thêm biến môi trường cho project, thay cho `dotenv`:
```toml
[env]
RAILS_ENV = "development"
DATABASE_URL = "postgres://localhost/myapp_development"
```
mise đọc được cả file `.tool-versions` của asdf, nên project cũ dùng asdf vẫn chạy bình thường.

**Task**
```sh
mise tasks                  # liệt kê các task
mise run start              # chạy task "start", ở đây là jekyll serve
```

**Xem và dọn dẹp**
```sh
mise ls                     # các version đã cài, version nào đang dùng
mise ls-remote ruby         # các version có thể cài
mise latest ruby            # version mới nhất
mise which ruby             # ruby đang dùng nằm ở đâu
mise outdated               # tool nào có version mới hơn
mise upgrade                # nâng lên version mới (trong phạm vi config cho phép)
mise uninstall ruby@3.1.3   # gỡ một version
mise prune                  # gỡ tất cả version không còn project nào dùng
```

**Chạy tạm một version khác**
```sh
mise exec node@20 -- node -v   # chạy với node 20 mà không đổi config
```

**Khi gặp lỗi**
```sh
mise doctor                 # kiểm tra setup có vấn đề gì không
mise trust                  # tin tưởng mise.toml của project vừa clone về
mise self-update            # cập nhật chính mise (nếu không cài bằng brew)
```
Khi clone một project lạ có file `mise.toml`, mise sẽ hỏi có tin file đó không, vì file config có thể chạy lệnh và set biến môi trường. Đọc qua rồi mới `mise trust`.

**Một kinh nghiệm**

Lúc chuyển máy, blog này dùng Ruby 3.1.3. mise phải build Ruby 3.1.3 từ source, và trên macOS mới thì build "thành công" nhưng thiếu thư viện `socket`, thế là `bundle install` không tải được gem nào. Ruby đời cũ build với compiler mới hay gặp kiểu lỗi này, mà lại không báo lỗi rõ ràng. Chuyển lên Ruby 3.4.13 thì mise tải luôn bản build sẵn, cài trong vài giây, chạy ngon. Bài học: nếu không bắt buộc thì dùng version Ruby còn được hỗ trợ. Version càng cũ trên máy càng mới thì càng dễ dính lỗi.

#### 8. fzf (và fd)
fzf là công cụ tìm kiếm "mờ" (fuzzy finder): gõ vài ký tự bất kỳ trong tên file hay lệnh là nó lọc ra ngay, không cần gõ chính xác. Đi kèm là **fd**, bản thay thế cho `find`, nhanh hơn và tự bỏ qua những file trong `.gitignore`.
```sh
brew install fzf fd
$(brew --prefix)/opt/fzf/install
```
Script `install` hỏi vài câu, cứ chọn có cho key bindings và auto-completion. Nó tạo file `~/.fzf.zsh` và thêm dòng `[ -f ~/.fzf.zsh ] && source ~/.fzf.zsh` vào `.zshrc`. Phần còn lại trong `.zshrc` (xem ở trên) là cấu hình riêng của mình: dùng `fd` để tìm file, giao diện hiện từ trên xuống, có preview bằng `bat`.

**Phím tắt hay dùng**

| Phím | Tác dụng |
|---|---|
| `Ctrl + T` | Tìm file, chọn xong thì đường dẫn được chèn vào lệnh đang gõ |
| `Ctrl + R` | Tìm trong history các lệnh đã gõ |
| `Alt + C` (hoặc `Esc` rồi `C`) | Tìm thư mục và `cd` vào đó |
| `**` rồi `Tab` | Ví dụ `zed **<Tab>`, `cd **<Tab>`: chọn file hoặc thư mục cho lệnh |
| `Tab` (trong fzf) | Chọn nhiều file cùng lúc (nhờ `--multi`) |
| `Ctrl + /` (trong fzf) | Đổi vị trí preview: dưới, ẩn, phải |
| `Ctrl + Y` (trong fzf) | Copy đường dẫn file đang chọn |
| `Shift + ↑ / ↓` (trong fzf) | Cuộn preview từng dòng |

Trên macOS, phím `Alt` là `Option (⌥)`. Nếu `Option + C` ra ký tự `ç` thay vì chạy fzf, thêm dòng `macos-option-as-alt = true` vào config của Ghostty. Hoặc không cần sửa gì: bấm `Esc`, thả ra, rồi bấm `C`. Trong terminal, `Esc` đứng trước một phím có tác dụng giống như giữ `Alt`.

**Không tìm file hệ thống và file cài đặt**

Mặc định khi đứng ở `~` mà bấm `Ctrl + T`, fzf sẽ lục cả `~/Library`, `.config`, `.ssh`... toàn những thứ không bao giờ muốn mở. Cách gọn nhất là khai báo các thư mục cần bỏ qua trong file ignore toàn cục của `fd`, cú pháp giống `.gitignore`. Mọi lệnh `fd` đều đọc file này, nên `Ctrl + T`, `Alt + C` và `**<Tab>` đều được áp dụng.

`~/.config/fd/ignore`
```gitignore
# ---- macOS: system & app data ----
Library/
Applications/
.Trash/
.DS_Store
.localized

# ---- macOS packages (app-managed libraries, look like single files in Finder) ----
*.photoslibrary/
*.photolibrary/
*.musiclibrary/
*.tvlibrary/
*.imovielibrary/
*.fcpbundle/
*.app/

# ---- Settings, credentials, shell state ----
.config/
.local/
.ssh/
.gnupg/
.aws/
.kube/
.docker/
.zsh_sessions/
.zcompdump*
*_history
.viminfo
.lesshst
.cups/
.vscode/
.cursor/
.claude/
.claude.json*
.dropbox/
.CFUserTextEncoding
.zshrc*
.zshenv
.zprofile
.zsh_plugins*
.bashrc
.bash_profile
.fzf.*

# ---- Caches & package managers ----
.cache/
.npm/
.bundle/
.gem/
.cargo/
.rustup/
.gradle/
.m2/

# ---- Build output & dependencies ----
.git/
node_modules/
vendor/
dist/
build/
.next/
.nuxt/
.turbo/
.venv/
venv/
__pycache__/
coverage/
target/
Pods/
.terraform/
```
Nhóm *macOS packages* là những thư mục mà Finder hiển thị như một file duy nhất, ví dụ `~/Pictures/Photos Library.photoslibrary` của app Photos. Bên trong là database, ảnh gốc đặt tên bằng mã UUID, thumbnail và rất nhiều file index, toàn dữ liệu do app tự quản lý. `fd` không biết khái niệm package nên vẫn đi vào trong, làm kết quả tìm kiếm đầy những file vô nghĩa. Ảnh lưu thẳng trong `~/Pictures` (không nằm trong thư viện Photos) thì vẫn tìm được bình thường.

Cần tìm trong những thư mục đã bỏ qua thì chạy `fd --no-global-ignore-file`.

**Vài kinh nghiệm**
- Lúc đầu mình viết `--exclude "$HOME/Library"` ngay trong lệnh `fd`, nhưng không có tác dụng: `--exclude` so khớp theo đường dẫn tương đối với thư mục đang tìm, không phải đường dẫn tuyệt đối. Ghi vào file ignore dưới dạng `Library/` thì mới đúng.
- Preview dùng `bat --style=numbers` mà vẫn không có số dòng? Khi output không phải terminal (như khung preview của fzf), bat tự tắt số dòng và tên file. Phải thêm `--decorations=always` (giống `--color=always` cho màu).
- Đừng thêm `--follow` (đi theo symlink) cho `fd`. Thư mục `~/Dropbox` thật ra là symlink tới `~/Library/CloudStorage/Dropbox`, nên với `--follow`, tìm từ `~` mất hơn một phút vì phải đi qua cả Dropbox. Bỏ `--follow` thì chưa tới 0.1 giây.

#### 9. bat
bat là `cat` có tô màu cú pháp, đánh số dòng và đánh dấu dòng thay đổi so với git. Preview trong `Ctrl + T` của fzf ở trên cũng dùng bat.
```sh
brew install bat
```
```sh
bat index.html              # xem file có tô màu
bat --list-themes           # xem trước tất cả theme
bat --generate-config-file  # tạo file config ~/.config/bat/config
```
Dùng quen rồi thì cho bat thay luôn `cat`, alias nằm trong file `aliases.zsh` ở trên:
```sh
alias cat='bat --paging=never'
```
- `--paging=never`: in hết nội dung ra màn hình giống `cat`, không mở trình xem từng trang (`less`) với file dài.
- Khi output được pipe sang lệnh khác (`cat file | grep ...`), bat tự in chữ thường không màu, không số dòng, nên dùng như `cat` bình thường.
- Cần đúng `cat` gốc thì gõ `\cat`. Alias chỉ có tác dụng khi gõ lệnh trong terminal, các script vẫn dùng `cat` gốc.

File config chỉ là các option mặc định, mỗi dòng một option. Mình chọn theme `OneHalfDark`, hiện số dòng và đánh dấu các dòng thay đổi so với git, bỏ phần header tên file cho gọn:

`~/.config/bat/config`
```sh
--theme="OneHalfDark"
--style="numbers,changes"
```

#### 10. Vim
Vim có sẵn trên macOS, không cần cài. Nhưng mở file lên thì toàn chữ trắng, không có syntax highlight, dù terminal hỗ trợ đủ màu.

Lý do: file cấu hình hệ thống `/usr/share/vim/vimrc` của macOS có dòng `let skip_defaults_vim=1`. Dòng này làm Vim bỏ qua file `defaults.vim`, mà `syntax on` lại nằm trong file đó. Cách sửa là tự tạo `~/.vimrc` và bật lên:

`~/.vimrc`
```vim
" ==================================
" SYNTAX HIGHLIGHTING
" ==================================
" macOS's /usr/share/vim/vimrc sets skip_defaults_vim, so Vim never
" turns syntax highlighting on by itself: do it here.
syntax on
filetype plugin indent on

" 24-bit colour (Ghostty supports it) and a dark built-in theme.
" Other built-in themes: :colorscheme <Tab>
if has('termguicolors')
  set termguicolors
endif
set background=dark
colorscheme habamax
```
- `syntax on`: bật tô màu cú pháp.
- `filetype plugin indent on`: Vim nhận ra loại file (Ruby, HTML, YAML...) và dùng đúng cách thụt lề cho loại file đó.
- `termguicolors`: dùng màu 24-bit, Ghostty hỗ trợ sẵn.
- `habamax` là theme tối có sẵn trong Vim. Muốn thử theme khác thì gõ `:colorscheme ` rồi bấm `Tab` để xem danh sách, ví dụ `unokai`, `sorbet`, `retrobox`, `wildcharm`. Ưng cái nào thì sửa tên trong `~/.vimrc`.

