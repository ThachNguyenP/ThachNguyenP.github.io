---
layout: post
title:  "209. My new setup (Ghostty, Antidote, Starship, Zed & mise)."
date:   2026-11-30 00:15:00 +0700
author: thach
categories: [Coding]
tags: [Cheatsheet, Terminal]
image: assets/images/post_209/dev-setup.png
---
Đổi máy mới, setup lại từ đầu, tiện thì bỏ luôn Oh My Zsh với mấy thứ cồng kềnh. Bộ mới gọn hơn: **Ghostty** làm terminal, **Antidote** quản lý plugin zsh, **Starship** làm prompt, **Zed** làm editor, **mise** quản lý version của Ruby, Node... Note lại để lần sau đổi máy chỉ việc copy.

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
```
Thứ tự quan trọng: antidote load plugin → `compinit` → starship → aliases → mise.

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
