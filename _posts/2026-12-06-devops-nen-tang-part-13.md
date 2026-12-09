---
layout: post
title:  "337. DevOps từ số 0 (Bài 13: Git cho DevOps)."
date:   2026-12-06 13:12:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [DevOps, Git]
image: assets/images/post_325/devops-nen-tang.jpg
series: devops-nen-tang
---
Developer dùng Git để quản lý code. Người làm DevOps dùng Git cho **mọi thứ**: code của app, file cấu hình, script deploy, pipeline CI, và ở các giai đoạn sau là cả hạ tầng (Terraform) lẫn trạng thái của cluster Kubernetes (GitOps). Lý do rất đơn giản: thứ gì nằm trong Git thì có lịch sử, có người duyệt, và quay lại được. Thứ gì chỉ nằm trên server thì một ngày nào đó sẽ mất, hoặc không ai nhớ tại sao nó lại như vậy.

Bài này không thay thế một khóa Git đầy đủ (xem thêm bài [Git command]({{ site.baseurl }}/git-command/)), mà tập trung vào những gì bạn sẽ làm hằng ngày, và những tình huống làm người mới hoảng: conflict, rebase, lỡ commit bí mật.

#### Ba vùng và một con trỏ

Git có ba vùng:

```
 working directory  ──git add──▶  staging area  ──git commit──▶  repository (lịch sử)
   (file bạn sửa)                 (thứ sẽ vào commit tới)          (các commit đã lưu)
```

- **Commit** là một bản chụp toàn bộ dự án tại một thời điểm, có tác giả, thời gian, lời nhắn, và trỏ về commit cha.
- **Branch** chỉ là một **con trỏ** tới một commit, tự dịch chuyển khi bạn commit thêm. Tạo branch tốn gần như bằng không.
- **HEAD** là con trỏ cho biết bạn đang đứng ở branch nào.
- **Remote** (thường tên `origin`) là bản repository ở nơi khác: GitHub, GitLab.

Nắm được "branch chỉ là con trỏ", phần lớn lệnh Git trở nên dễ hiểu.

#### Đưa app todo vào Git

Cấu hình một lần trên máy thật:

```bash
git config --global user.name "Tên Bạn"
git config --global user.email "ban@example.com"
git config --global init.defaultBranch main
```

Gom mọi thứ của app thành một dự án:

```
todo/
├── .gitignore
├── README.md
├── app.py
├── deploy.sh
└── deploy/
    ├── todo.service
    ├── todo-backup
    ├── todo-backup.service
    └── todo-backup.timer
```

Các file trong `deploy/` là những file bạn đã viết tay trên máy lab ở bài 5, copy về bằng <mark>scp lab:/etc/systemd/system/todo.service deploy/</mark>. Từ giờ, **bản trong Git là bản gốc**, bản trên server chỉ là bản được deploy ra.

Trước commit đầu tiên, tạo `.gitignore` để Git bỏ qua những thứ không được phép vào repository:

```
# dữ liệu và file sinh ra khi chạy
todos.json
*.tmp
*.log
__pycache__/

# bí mật
.env
*.pem
```

```bash
cd todo
git init
git add .
git status
git commit -m "Todo API và file deploy systemd"
```

#### Vòng lặp hằng ngày

```bash
git status                     # đang có gì thay đổi
git diff                       # thay đổi chưa add
git diff --staged              # thay đổi đã add, sắp commit
git add app.py                 # chọn file
git add -p                     # chọn từng đoạn thay đổi, rất nên dùng
git commit -m "Thêm endpoint /version"
git log --oneline --graph -10  # lịch sử dạng gọn
```

Hãy đọc <mark>git diff --staged</mark> trước mỗi lần commit. Đó là lúc cuối cùng để phát hiện một dòng debug, một mật khẩu, hay một file không định commit.

Lời nhắn commit tốt nói **vì sao**, không chỉ **cái gì**: "Tăng RestartSec lên 5s để tránh crash loop khi DB khởi động chậm" có ích hơn nhiều so với "sửa service".

#### Branch và merge

Mỗi thay đổi làm trên một branch riêng, xong thì gộp vào `main`:

```bash
git switch -c add-version          # tạo branch mới và chuyển sang
# sửa app.py, thêm endpoint /version
git commit -am "Thêm endpoint /version"
git switch main
git merge add-version
git branch -d add-version          # xóa branch đã gộp
```

Nếu `main` không có commit mới nào từ lúc tách branch, Git chỉ việc đẩy con trỏ `main` lên (**fast-forward**). Nếu cả hai bên đều có commit mới, Git tạo một **merge commit** có hai cha.

#### Conflict

Conflict xảy ra khi hai branch sửa **cùng một chỗ** theo hai cách khác nhau, Git không tự quyết được. Tạo một conflict để luyện:

```bash
git switch -c health-v2
sed -i.bak 's/{"status": "ok"}/{"status": "ok", "version": 2}/' app.py && rm app.py.bak
git commit -am "Health trả về version"

git switch main
sed -i.bak 's/{"status": "ok"}/{"status": "healthy"}/' app.py && rm app.py.bak
git commit -am "Đổi chữ ok thành healthy"

git merge health-v2
```
```
Auto-merging app.py
CONFLICT (content): Merge conflict in app.py
Automatic merge failed; fix conflicts and then commit the result.
```

(Lệnh `sed -i.bak ... && rm *.bak` chạy được cả trên macOS lẫn Linux, vì `sed -i` của hai hệ điều hành khác nhau một chút.)

Mở `app.py`, chỗ xung đột được đánh dấu:

```
<<<<<<< HEAD
            self.send_json(200, {"status": "healthy"})
=======
            self.send_json(200, {"status": "ok", "version": 2})
>>>>>>> health-v2
```

Phần trên `=======` là của branch hiện tại (`HEAD`, tức `main`), phần dưới là của branch đang gộp vào. Sửa thành nội dung cuối cùng bạn muốn, **xóa hết ba dòng đánh dấu**, rồi:

```bash
git add app.py
git commit                 # Git đã soạn sẵn lời nhắn merge
```

Không chắc thì <mark>git merge --abort</mark> để quay về như trước khi merge. Conflict không phải lỗi, chỉ là Git hỏi ý bạn.

#### Rebase

**Rebase** là cách khác để đưa branch của bạn lên trên những thay đổi mới của `main`: thay vì tạo merge commit, Git "nhấc" các commit của bạn ra và đặt lại lên đầu `main`, như thể bạn bắt đầu làm từ phiên bản mới nhất. Lịch sử thành một đường thẳng, dễ đọc.

```bash
git switch my-feature
git rebase main
# nếu có conflict: sửa file, git add, rồi
git rebase --continue      # hoặc git rebase --abort để hủy
```

Quy tắc vàng: **không rebase những commit đã push và người khác đang dùng**. Rebase tạo ra commit mới (mã hash mới), người khác đang dựa trên commit cũ sẽ gặp rắc rối. Rebase branch của riêng bạn trước khi mở pull request thì hoàn toàn ổn.

Khi kéo code về, dùng <mark>git pull --rebase</mark> để tránh những merge commit vô nghĩa kiểu "Merge branch 'main' of github.com:...". Đặt làm mặc định: <mark>git config --global pull.rebase true</mark>.

#### Remote và pull request

Tạo một repository trống trên GitHub (hoặc GitLab), rồi:

```bash
git remote add origin git@github.com:ten-ban/todo.git
git push -u origin main
```

Địa chỉ dạng `git@github.com:...` dùng SSH: thêm public key của bạn (bài 11) vào phần cài đặt SSH keys trên GitHub là push được, không cần mật khẩu.

Quy trình làm việc nhóm phổ biến:

1. Tạo branch từ `main` mới nhất.
2. Commit, push branch lên remote.
3. Mở **pull request** (PR): đồng đội đọc thay đổi, góp ý, và (ở giai đoạn CI/CD) máy tự chạy test.
4. Được duyệt thì merge vào `main`.
5. `main` được deploy.

Trên GitHub, bật **branch protection** cho `main`: cấm push thẳng, bắt buộc qua PR và có người duyệt. Với repository chứa cấu hình hạ tầng, đây là lớp bảo vệ quan trọng không kém firewall.

#### Hoàn tác

| Tình huống | Lệnh |
|---|---|
| Bỏ thay đổi chưa add của một file | <mark>git restore app.py</mark> |
| Bỏ một file khỏi staging (giữ thay đổi) | <mark>git restore --staged app.py</mark> |
| Sửa commit **vừa tạo, chưa push** | <mark>git commit --amend</mark> |
| Đảo ngược một commit **đã push** | <mark>git revert abc123</mark>: tạo commit mới làm ngược lại, an toàn với người khác |
| Quay hẳn về một commit, xóa mọi thứ sau đó | <mark>git reset --hard abc123</mark>: nguy hiểm, chỉ dùng trên branch riêng |
| "Tôi vừa reset nhầm, mất hết rồi" | <mark>git reflog</mark>: nhật ký mọi vị trí HEAD từng đứng, tìm lại commit và <mark>git reset --hard</mark> về đó |

Trên production, khi một bản deploy gây lỗi, cách an toàn là <mark>git revert</mark> commit gây lỗi rồi deploy lại: lịch sử ghi rõ chuyện gì đã xảy ra và đã được sửa thế nào.

#### Lỡ commit bí mật

Bạn lỡ commit một file `.env` chứa mật khẩu database, rồi xóa nó ở commit sau. Mật khẩu **vẫn còn** trong lịch sử, ai clone repository cũng xem lại được. Nếu đã push lên remote, nhất là repository công khai, hãy coi như nó đã bị lộ: có bot quét GitHub tìm khóa AWS, token chỉ trong vài phút.

Việc đầu tiên phải làm: **đổi ngay mật khẩu, thu hồi khóa** (rotate). Xóa khỏi lịch sử (bằng `git filter-repo`) là việc làm sau, và không thay thế được việc đổi khóa.

Phòng còn hơn chữa:

- Tạo `.gitignore` trước commit đầu tiên.
- Đọc <mark>git diff --staged</mark> trước khi commit.
- Dùng công cụ quét bí mật như **gitleaks** chạy trước mỗi commit, và bật tính năng secret scanning của GitHub.

#### Nâng cấp deploy.sh

Script deploy ở bài 11 copy bất cứ thứ gì đang có trên máy bạn, kể cả code đang sửa dở. Giờ có Git, ta chỉ cho deploy những gì đã commit, và ghi lại phiên bản đã deploy:

```bash
#!/usr/bin/env bash
set -euo pipefail
HOST=${1:-lab}

if ! git diff --quiet || ! git diff --staged --quiet; then
  echo "Còn thay đổi chưa commit, không deploy." >&2
  exit 1
fi
VERSION=$(git rev-parse --short HEAD)

echo "==> deploy $VERSION lên $HOST"
scp -q app.py "$HOST":/tmp/app.py
ssh "$HOST" "sudo install -o root -g root -m 644 /tmp/app.py /opt/todo/app.py \
  && echo $VERSION | sudo tee /opt/todo/VERSION > /dev/null \
  && sudo systemctl restart todo"

sleep 1
ssh "$HOST" 'curl -fsS localhost:8000/health' && echo
echo "==> xong: $HOST đang chạy $VERSION"
```

Giờ bất kỳ lúc nào, <mark>ssh lab cat /opt/todo/VERSION</mark> cho biết server đang chạy đúng commit nào, và <mark>git show</mark> commit đó cho biết chính xác code trên server.

Với bản phát hành quan trọng, đánh **tag**:

```bash
git tag -a v1.0.0 -m "Bản đầu tiên chạy trên VPS"
git push origin v1.0.0
```

#### Thực hành

1. Đưa app todo và các file deploy vào Git như trên, đẩy lên một repository **private** trên GitHub.
2. Làm lại bài tập conflict ở trên, giải quyết nó bằng cách giữ cả hai ý: `{"status": "healthy", "version": 2}`.
3. Tạo hai commit trên một branch, trong lúc đó tạo một commit khác trên `main`. Rebase branch lên `main`, rồi xem <mark>git log --oneline --graph --all</mark> trước và sau.
4. Dùng <mark>git reset --hard HEAD~2</mark> để "mất" hai commit, rồi dùng <mark>git reflog</mark> lấy lại chúng.
5. Sửa `app.py` mà không commit, chạy `./deploy.sh`. Script có từ chối không?

#### Tóm tắt

- Mọi thứ: code, cấu hình, script deploy, sau này là hạ tầng, đều nằm trong Git. Bản trong Git là bản gốc.
- Branch là con trỏ. Mỗi thay đổi làm trên branch riêng, qua pull request rồi mới vào `main`.
- Conflict là Git hỏi ý bạn: sửa file, xóa dấu đánh dấu, add, commit.
- Rebase cho lịch sử thẳng, nhưng không rebase commit đã chia sẻ. Đã push thì hoàn tác bằng `revert`. `reflog` cứu bạn khi reset nhầm.
- Lỡ commit bí mật thì đổi khóa ngay. `.gitignore` từ commit đầu tiên.
- Chỉ deploy code đã commit, và ghi lại phiên bản đang chạy trên server.

Bài tiếp theo: **Nginx**, cánh cửa duy nhất mở ra Internet cho app todo.
