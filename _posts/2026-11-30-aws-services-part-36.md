---
layout: post
title:  "259. AWS cho backend developer (Bài 36: Cognito: user pool, managed login, kiểm tra JWT ở API và identity pool)."
date:   2026-11-30 13:50:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, Cognito, OAuth, JWT, IAM, Terraform]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 36
---
Từ Bài 32 tới giờ, mọi todo trong bảng DynamoDB đều thuộc một owner chung là `public`: ai mở trang cũng thấy và thêm được todo của người khác, vì app chưa biết người đang gọi là ai. Bài này thêm phần đó bằng **Amazon Cognito**, dịch vụ quản lý người dùng của AWS. Cognito giữ tài khoản và mật khẩu, có sẵn trang đăng ký và đăng nhập, và sau khi đăng nhập thì phát cho trình duyệt các **JWT** (JSON Web Token). API của ta chỉ cần kiểm tra token đó là biết người gọi là ai, rồi dùng id của họ làm owner trong DynamoDB.

Ta tạo một user pool bằng console để xem Cognito hỏi những gì, rồi tạo user pool thật cho todo app bằng Terraform. Sau đó ta tạo người dùng và đăng nhập bằng CLI, đọc từng trường trong token, sửa todo API để kiểm tra chữ ký JWT bằng thư viện chuẩn của Python, và sửa frontend để đăng nhập qua trang managed login theo luồng authorization code + PKCE. Cuối bài là identity pool, phần còn lại của Cognito, dùng để đổi token lấy credentials AWS tạm thời.

> **Trong bài này**
> - **Bạn sẽ làm được:** phân biệt user pool và identity pool; tạo user pool và app client bằng console và Terraform, giải thích từng tham số; tạo người dùng, đăng nhập và đọc ID token, access token, refresh token; kiểm tra JWT ở API (chữ ký, issuer, loại token, app client, hạn dùng); đăng nhập từ frontend bằng authorization code + PKCE; tách todo theo người dùng; đổi ID token lấy credentials AWS qua identity pool.
> - **Thời gian:** khoảng 1,5 giờ.
> - **Chi phí:** user pool gói Essentials miễn phí cho 10.000 người dùng hoạt động mỗi tháng (MAU), lab chỉ có vài người dùng nên không tốn gì. Phần tốn tiền là hạ tầng chạy app dựng lại từ các bài trước: ALB, hai máy `t4g.micro`, ba interface endpoint SSM, CloudFront. Một buổi lab vài giờ hết khoảng 0,5 USD.
> - **Cần có:** `infra/network` có endpoint SSM, bảng `todos` (`infra/dynamodb`), cây cấu hình `/todo/prod` (`infra/config`), `infra/asg`, `infra/web` và hosted zone từ các bài trước.
> - **Đề thi SAA-C03:** thuộc D1 (bảo mật). Đề hay hỏi: user pool hay identity pool, đăng nhập bằng Google/Facebook/SAML, ALB và API Gateway tích hợp Cognito, cấp quyền AWS tạm thời cho người dùng app mobile.

> **Thuật ngữ trong bài**
> - **User pool**: thư mục người dùng của app: giữ tài khoản, mật khẩu, thuộc tính (email...), và phát JWT khi đăng nhập thành công.
> - **App client**: cấu hình của một ứng dụng được phép dùng user pool: luồng đăng nhập nào, callback URL nào, token sống bao lâu.
> - **Managed login**: trang đăng ký và đăng nhập do Cognito host sẵn, ở domain `<prefix>.auth.<region>.amazoncognito.com` hoặc domain riêng.
> - **JWT**: chuỗi gồm ba phần base64url nối bằng dấu chấm: header, payload (các **claim**) và chữ ký.
> - **JWKS**: danh sách khoá công khai của user pool, dùng để kiểm chữ ký JWT.
> - **PKCE**: phần mở rộng của OAuth cho ứng dụng không giữ được bí mật (trình duyệt, mobile): chứng minh người đổi code lấy token chính là người đã bắt đầu đăng nhập.
> - **MAU** (monthly active users): số người dùng có ít nhất một lần đăng nhập, đăng ký, làm mới token... trong tháng; Cognito tính tiền theo con số này.
> - **Identity pool**: phần của Cognito đổi token đăng nhập lấy credentials AWS tạm thời, để app gọi thẳng dịch vụ AWS.

#### 1. Cognito gồm những gì

Cognito có hai phần độc lập, thường bị nhầm với nhau:

| | User pool | Identity pool |
|---|---|---|
| Trả lời câu hỏi | Người này là ai (xác thực) | Người này được gọi dịch vụ AWS nào (cấp quyền AWS) |
| Đầu vào | Email và mật khẩu, hoặc đăng nhập qua Google, Facebook, SAML, OIDC | Token từ user pool, Google, Facebook, SAML..., hoặc không có gì (khách) |
| Đầu ra | JWT: ID token, access token, refresh token | Credentials AWS tạm thời (access key, secret key, session token) của một IAM role |
| Dùng khi | App của bạn có đăng nhập, API của bạn kiểm tra token | App mobile hoặc trình duyệt cần gọi thẳng S3, DynamoDB... mà không qua backend |

Todo app chỉ cần user pool: người dùng đăng nhập, frontend gửi access token cho API, API kiểm tra token rồi tự gọi DynamoDB bằng IAM role của máy. Identity pool xuất hiện ở mục 7 để bạn thấy nó khác thế nào, vì đề thi rất hay hỏi chỗ này.

User pool có ba **feature plan**, chọn cho từng user pool:

| Plan | Giá (Singapore, bậc đầu) | Miễn phí | Có gì |
|---|---|---|---|
| Lite | 0,0055 USD mỗi MAU | 10.000 MAU mỗi tháng | Đăng ký, đăng nhập, MFA, liên kết Google/SAML; chỉ có hosted UI cổ điển |
| Essentials | 0,015 USD mỗi MAU | 10.000 MAU mỗi tháng | Mọi thứ của Lite, thêm managed login (giao diện mới, chỉnh được), passkey, đăng nhập bằng mã một lần qua email/SMS. Mặc định cho user pool mới |
| Plus | 0,02 USD mỗi MAU | Không có | Thêm threat protection: phát hiện đăng nhập bất thường, chặn mật khẩu đã bị lộ |

Người dùng đăng nhập qua SAML hoặc OIDC (ví dụ Okta, Entra ID) được tính riêng: 50 MAU đầu miễn phí. Ứng dụng gọi ứng dụng (machine-to-machine, luồng client credentials) tính theo số lần cấp token, không có miễn phí. User pool tạo trước tháng 11/2024 vẫn giữ mức miễn phí cũ 50.000 MAU.

Luồng đăng nhập mà todo app sẽ dùng ở cuối bài trông như sau. Mật khẩu chỉ đi tới Cognito, không bao giờ qua frontend hay API của ta:

![Luồng đăng nhập authorization code + PKCE và gọi API bằng access token](/assets/images/post_259/login-flow.svg)

#### 2. Tạo user pool bằng console

Console có một trang hướng dẫn tên **Set up resources for your application** (mở Cognito, bấm **Get started for free in less than five minutes**). Trang này tạo cùng lúc một user pool, một app client và một domain cho trang đăng nhập, rồi đưa ví dụ code cho framework bạn chọn. Ta dùng nó để xem Cognito hỏi những gì; user pool thật của todo app sẽ tạo bằng Terraform ở mục 3.

Câu hỏi đầu tiên là loại ứng dụng. Loại ứng dụng quyết định app client có **client secret** hay không. Ứng dụng web truyền thống (code chạy trên server) giữ được bí mật nên có secret. Ứng dụng chạy trong trình duyệt (SPA) hay mobile thì không, vì mọi thứ gửi xuống máy người dùng đều đọc được. Todo frontend là trang tĩnh chạy JavaScript trên trình duyệt, nên chọn **Single-page application (SPA)**:

![Chọn loại ứng dụng và đặt tên](/assets/images/post_259/console-01-app-type.jpg)

Phần **Configure options** chọn cách người dùng định danh khi đăng nhập. Tích chọn **Email**: người dùng đăng nhập bằng email, không phải nghĩ thêm một username. **Self-registration** để mặc định là bật, nghĩa là trang đăng nhập có nút **Sign up** và ai trên Internet cũng tự đăng ký được:

![Định danh đăng nhập và tự đăng ký](/assets/images/post_259/console-02-options.jpg)

Phần cuối là thuộc tính bắt buộc khi đăng ký và **return URL**, địa chỉ Cognito chuyển người dùng về sau khi đăng nhập xong. Cognito chỉ nhận HTTPS, trừ `http://localhost`, `http://127.0.0.1` và `http://[::1]` để thử trên máy. Ta nhập `http://localhost:8080/`. Dòng cảnh báo màu vàng rất quan trọng: định danh đăng nhập và thuộc tính bắt buộc **không đổi được** sau khi tạo; muốn đổi phải tạo user pool mới và chuyển người dùng sang.

![Thuộc tính bắt buộc và return URL](/assets/images/post_259/console-03-return-url.jpg)

Bấm **Create user directory**, vài giây sau console báo đã tạo xong ứng dụng và user pool, rồi hiện code mẫu cho React, Angular hoặc JavaScript:

![Console báo đã tạo user pool](/assets/images/post_259/console-04-created.jpg)

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| Application type | Loại ứng dụng, quyết định app client có client secret hay không | Single-page application | Code đăng nhập chạy trên server: Traditional web application. Dịch vụ gọi dịch vụ: Machine-to-machine |
| Sign-in identifiers | Người dùng gõ gì để đăng nhập: email, số điện thoại, username | Email | App cần tên hiển thị cố định hoặc người dùng không có email: thêm Username. Không đổi được sau khi tạo |
| Self-registration | Có cho người lạ tự đăng ký hay không | Bật | App nội bộ, chỉ admin tạo tài khoản: tắt |
| Required attributes | Thuộc tính phải điền khi đăng ký | Không chọn thêm (email đã bắt buộc vì là định danh) | Cần tên, số điện thoại... ngay từ đầu. Không đổi được sau khi tạo |
| Return URL | Nơi Cognito trả người dùng về kèm `code` sau khi đăng nhập | `http://localhost:8080/` | URL thật của frontend, luôn là HTTPS |

Trang hướng dẫn chỉ hỏi năm thứ này, còn lại nó tự chọn. Đọc lại bằng CLI để xem nó đã chọn gì:

```text
$ aws cognito-idp describe-user-pool --user-pool-id $CONSOLE_POOL --query "UserPool.{Tier:UserPoolTier,Domain:Domain,DeletionProtection:DeletionProtection,Password:Policies.PasswordPolicy.MinimumLength,MFA:MfaConfiguration,SignIn:Policies.SignInPolicy.AllowedFirstAuthFactors}"
{
    "Tier": "ESSENTIALS",
    "Domain": "ap-southeast-1r9qiw4aaw",
    "DeletionProtection": "ACTIVE",
    "Password": 8,
    "MFA": "OFF",
    "SignIn": [
        "PASSWORD"
    ]
}
$ aws cognito-idp describe-user-pool-client --user-pool-id $CONSOLE_POOL --client-id $CONSOLE_CLIENT --query "UserPoolClient.{Name:ClientName,Secret:ClientSecret,Flows:AllowedOAuthFlows,Scopes:AllowedOAuthScopes,Callback:CallbackURLs,AuthFlows:ExplicitAuthFlows,Access:AccessTokenValidity,Id:IdTokenValidity,Refresh:RefreshTokenValidity,Units:TokenValidityUnits}"
{
    "Name": "todo-console-web",
    "Secret": null,
    "Flows": [
        "code"
    ],
    "Scopes": [
        "email",
        "openid",
        "phone"
    ],
    "Callback": [
        "http://localhost:8080/"
    ],
    "AuthFlows": [
        "ALLOW_REFRESH_TOKEN_AUTH",
        "ALLOW_USER_AUTH",
        "ALLOW_USER_SRP_AUTH"
    ],
    "Access": 60,
    "Id": 60,
    "Refresh": 5,
    "Units": {
        "AccessToken": "minutes",
        "IdToken": "minutes",
        "RefreshToken": "days"
    }
}
```

Vài điểm đáng chú ý. User pool mới mặc định ở plan **Essentials**. Console tự tạo một domain cho trang đăng nhập (`Domain`), bật **deletion protection** (không xoá nhầm được), và để mật khẩu tối thiểu 8 ký tự. App client không có secret (`Secret: null`), chỉ cho luồng `code`, và refresh token sống 5 ngày. `ALLOW_USER_AUTH` là luồng đăng nhập kiểu mới, cho phép chọn passkey hoặc mã một lần thay mật khẩu.

User pool này chỉ để xem, nên ta xoá luôn. Lần xoá đầu bị từ chối vì deletion protection đang bật:

```text
$ aws cognito-idp delete-user-pool --user-pool-id $CONSOLE_POOL

aws: [ERROR]: An error occurred (InvalidParameterException) when calling the DeleteUserPool operation: The user pool cannot be deleted because deletion protection is activated. Deletion protection must be inactivated first.
```

Tắt deletion protection bằng `update-user-pool` thì được, nhưng lệnh này có một cái bẫy:

```text
$ aws cognito-idp update-user-pool --user-pool-id $CONSOLE_POOL --deletion-protection INACTIVE
(không in gì: thành công)
```

`UpdateUserPool` không phải lệnh "chỉ đổi trường tôi đưa". Trường nào bạn không đưa vào thì bị đặt về giá trị mặc định. Thử với một user pool có tự xác minh email:

```text
$ aws cognito-idp create-user-pool --pool-name reset-test --auto-verified-attributes email --username-attributes email --deletion-protection ACTIVE --query "UserPool.{Id:Id,AutoVerified:AutoVerifiedAttributes,DeletionProtection:DeletionProtection}"
{
    "Id": "ap-southeast-1_KHI70110p",
    "AutoVerified": [
        "email"
    ],
    "DeletionProtection": "ACTIVE"
}
$ aws cognito-idp update-user-pool --user-pool-id $TEST_POOL --deletion-protection INACTIVE
(không in gì: thành công)
$ aws cognito-idp describe-user-pool --user-pool-id $TEST_POOL --query "UserPool.{AutoVerified:AutoVerifiedAttributes,DeletionProtection:DeletionProtection}"
{
    "AutoVerified": null,
    "DeletionProtection": "INACTIVE"
}
```

`AutoVerified` từ `email` bị đặt về `null`: user pool không còn tự gửi mã xác minh email khi đăng ký nữa, dù ta chỉ muốn tắt deletion protection. Khi sửa user pool bằng CLI hay SDK, đọc cấu hình hiện tại bằng `describe-user-pool` rồi gửi lại đủ mọi trường. Terraform làm việc đó thay bạn, vì nó luôn gửi toàn bộ cấu hình đang khai báo.

Xoá lần nữa vẫn chưa được, vì user pool còn domain:

```text
$ aws cognito-idp delete-user-pool --user-pool-id $CONSOLE_POOL

aws: [ERROR]: An error occurred (InvalidParameterException) when calling the DeleteUserPool operation: User pool cannot be deleted. It has a domain configured that should be deleted first.
$ aws cognito-idp delete-user-pool-domain --user-pool-id $CONSOLE_POOL --domain ap-southeast-1r9qiw4aaw
(không in gì: thành công)
$ aws cognito-idp delete-user-pool --user-pool-id $CONSOLE_POOL
(không in gì: thành công)
$ aws cognito-idp list-user-pools --max-results 10 --query "UserPools[].Name"
[
    "todo-users"
]
```

Thứ tự xoá là domain trước, user pool sau (`todo-users` còn lại trong danh sách là user pool tạo bằng Terraform ở mục 3). Với Terraform bạn không phải nhớ thứ tự này, vì `aws_cognito_user_pool_domain` phụ thuộc vào `aws_cognito_user_pool` nên được xoá trước.

#### 3. User pool của todo app bằng Terraform

User pool thật nằm trong stack mới `infra/auth`. Ngoài user pool, stack này tạo app client cho frontend, domain cho trang đăng nhập, và ghi các thông tin app cần vào cây Parameter Store `/todo/prod` của Bài 34, để app đọc lúc khởi động như mọi cấu hình khác. Stack dùng thêm hai provider nhỏ: `http` để tải JWKS và `random` để sinh hậu tố cho domain.

```hcl
resource "aws_cognito_user_pool" "todo" {
  name = "todo-users"

  # Người dùng đăng nhập bằng email thay cho username riêng
  username_attributes      = ["email"]
  auto_verified_attributes = ["email"]

  # Feature plan: Essentials là mặc định cho user pool mới, 10.000 MAU đầu miễn phí
  user_pool_tier = "ESSENTIALS"

  password_policy {
    minimum_length                   = 12
    require_lowercase                = true
    require_uppercase                = true
    require_numbers                  = true
    require_symbols                  = false
    temporary_password_validity_days = 7
  }

  # Quên mật khẩu: gửi mã qua email đã xác minh
  account_recovery_setting {
    recovery_mechanism {
      name     = "verified_email"
      priority = 1
    }
  }

  # Email do Cognito tự gửi: đủ cho lab, giới hạn số email mỗi ngày.
  # Production dùng SES (email_sending_account = "DEVELOPER").
  email_configuration {
    email_sending_account = "COGNITO_DEFAULT"
  }

  # Lab cần xoá được; production nên để ACTIVE
  deletion_protection = "INACTIVE"
}

# App client cho frontend chạy trong trình duyệt: public client, không có client secret,
# vì mọi thứ gửi xuống trình duyệt đều bị người dùng đọc được.
resource "aws_cognito_user_pool_client" "web" {
  name         = "todo-web"
  user_pool_id = aws_cognito_user_pool.todo.id

  generate_secret = false

  # Đăng nhập qua trang managed login bằng authorization code (kèm PKCE, do frontend tạo)
  allowed_oauth_flows_user_pool_client = true
  allowed_oauth_flows                  = ["code"]
  allowed_oauth_scopes                 = ["openid", "email"]
  supported_identity_providers         = ["COGNITO"]
  callback_urls                        = [local.site_url]
  logout_urls                          = [local.site_url]

  # USER_PASSWORD_AUTH chỉ để thử bằng CLI trong lab; frontend thật không cần
  explicit_auth_flows = ["ALLOW_USER_SRP_AUTH", "ALLOW_REFRESH_TOKEN_AUTH", "ALLOW_USER_PASSWORD_AUTH"]

  access_token_validity  = 60
  id_token_validity      = 60
  refresh_token_validity = 30
  token_validity_units {
    access_token  = "minutes"
    id_token      = "minutes"
    refresh_token = "days"
  }

  # Sai email hay sai mật khẩu đều trả cùng một lỗi, để không dò được email nào đã đăng ký
  prevent_user_existence_errors = "ENABLED"
  enable_token_revocation       = true
}

# Domain cho trang đăng nhập (managed login): https://<prefix>.auth.<region>.amazoncognito.com
resource "random_string" "suffix" {
  length  = 6
  special = false
  upper   = false
}

resource "aws_cognito_user_pool_domain" "todo" {
  domain                = "todo-lab-${random_string.suffix.result}"
  user_pool_id          = aws_cognito_user_pool.todo.id
  managed_login_version = 2 # 2 = managed login (mới), 1 = hosted UI cổ điển
}

# Managed login cần một branding style cho app client; dùng giao diện mặc định của Cognito
resource "aws_cognito_managed_login_branding" "web" {
  user_pool_id                = aws_cognito_user_pool.todo.id
  client_id                   = aws_cognito_user_pool_client.web.id
  use_cognito_provided_values = true
}

```

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| `username_attributes` | Người dùng đăng nhập bằng gì thay cho username | `email` | Cần username riêng: bỏ tham số này, dùng `alias_attributes`. Không đổi được sau khi tạo |
| `auto_verified_attributes` | Cognito tự gửi mã xác minh cho thuộc tính nào khi đăng ký | `email` | Xác minh qua SMS: `phone_number` (tốn phí SMS) |
| `user_pool_tier` | Feature plan | `ESSENTIALS`, có managed login | Chỉ cần đăng nhập cơ bản, nhiều người dùng: `LITE`. Cần chặn đăng nhập bất thường: `PLUS` |
| `password_policy` | Độ dài và loại ký tự bắt buộc của mật khẩu | 12 ký tự, có chữ hoa, chữ thường, số | Theo chính sách bảo mật của công ty |
| `account_recovery_setting` | Quên mật khẩu thì gửi mã qua đâu | Email đã xác minh | Có số điện thoại đã xác minh: thêm SMS làm lựa chọn thứ hai |
| `email_configuration` | Ai gửi email (mã xác minh, quên mật khẩu) | `COGNITO_DEFAULT`: Cognito tự gửi, số email mỗi ngày bị giới hạn thấp | Production: `DEVELOPER` với Amazon SES, gửi từ domain của bạn |
| `deletion_protection` | Chặn xoá user pool | `INACTIVE` để lab xoá được | Production: `ACTIVE` |
| `generate_secret` | App client có client secret hay không | `false`: frontend chạy trên trình duyệt | Backend tự đổi code lấy token: `true` |
| `allowed_oauth_flows` | Luồng OAuth app client được dùng | `code` (authorization code) | Gần như luôn là `code`. `implicit` trả token thẳng trên URL, đã lỗi thời. `client_credentials` cho machine-to-machine |
| `allowed_oauth_scopes` | Scope frontend được xin | `openid`, `email` | Cần tên, ảnh...: thêm `profile`. API tự định nghĩa scope: thêm resource server |
| `callback_urls`, `logout_urls` | URL được phép nhận người dùng sau khi đăng nhập, đăng xuất | `https://todo.example.com/` | Thêm `http://localhost:...` khi phát triển trên máy |
| `explicit_auth_flows` | Luồng đăng nhập bằng API (không qua trang managed login) | SRP, refresh token, và `USER_PASSWORD_AUTH` để thử bằng CLI | Production bỏ `USER_PASSWORD_AUTH`: mật khẩu gửi thẳng lên API. SRP chứng minh biết mật khẩu mà không gửi nó đi |
| `*_token_validity` | Token sống bao lâu | Access và ID 60 phút, refresh 30 ngày | Ngân hàng: access 5–15 phút, refresh ngắn. App ít nhạy cảm: refresh dài để người dùng ít phải đăng nhập lại |
| `prevent_user_existence_errors` | Sai email và sai mật khẩu trả cùng một lỗi | `ENABLED` | Không có lý do tắt |
| `enable_token_revocation` | Cho phép thu hồi refresh token | `true` | Không có lý do tắt |
| `managed_login_version` | Giao diện trang đăng nhập | `2`: managed login | `1`: hosted UI cổ điển, bắt buộc với plan Lite |

Phần cuối stack ghi bốn parameter cho app: issuer, client id, domain đăng nhập và JWKS. JWKS là danh sách khoá công khai dùng để kiểm chữ ký token, nằm ở `https://cognito-idp.<region>.amazonaws.com/<user pool id>/.well-known/jwks.json`. Máy app ở subnet private không có NAT nên không tự tải được. Interface endpoint của Cognito (`cognito-idp`) cũng không giúp được: theo tài liệu của Cognito, user pool có domain không dùng được với PrivateLink, và các địa chỉ của domain (trang đăng nhập, `/oauth2/*`) luôn thất bại khi gọi qua endpoint. Vì vậy Terraform tải JWKS lúc apply rồi cất vào Parameter Store:

```hcl
# ---------- Tham số cho app, ghi vào cây Parameter Store của Bài 34 ----------
locals {
  issuer       = "https://cognito-idp.${var.region}.amazonaws.com/${aws_cognito_user_pool.todo.id}"
  login_domain = "https://${aws_cognito_user_pool_domain.todo.domain}.auth.${var.region}.amazoncognito.com"
}

# Máy app nằm ở subnet private không có NAT nên không tự tải JWKS được.
# Terraform tải JWKS lúc apply rồi cất vào Parameter Store.
data "http" "jwks" {
  url = "${local.issuer}/.well-known/jwks.json"
}

resource "aws_ssm_parameter" "issuer" {
  name  = "${var.config_path}/cognito_issuer"
  type  = "String"
  value = local.issuer
}

resource "aws_ssm_parameter" "client_id" {
  name  = "${var.config_path}/cognito_client_id"
  type  = "String"
  value = aws_cognito_user_pool_client.web.id
}

resource "aws_ssm_parameter" "login_domain" {
  name  = "${var.config_path}/cognito_domain"
  type  = "String"
  value = local.login_domain
}

resource "aws_ssm_parameter" "jwks" {
  name  = "${var.config_path}/cognito_jwks"
  type  = "String"
  value = data.http.jwks.response_body
}
```

Đánh đổi của cách này: khi Cognito đổi khoá ký (hiếm, nhưng có thể), token mới mang `kid` mà app chưa biết và bị từ chối, cho tới khi chạy lại `terraform apply` và khởi động lại app. Một app có đường ra Internet (NAT hoặc chạy ngoài VPC) thường tải JWKS lúc khởi động và tải lại khi gặp `kid` lạ.

```bash
terraform -chdir=infra/auth init
terraform -chdir=infra/auth apply
```

```text
random_string.suffix: Creating...
random_string.suffix: Creation complete after 0s [id=zz48zk]
aws_cognito_user_pool.todo: Creating...
aws_cognito_user_pool.todo: Creation complete after 3s [id=ap-southeast-1_Gz8ZfFYIp]
aws_cognito_user_pool_domain.todo: Creating...
aws_ssm_parameter.issuer: Creating...
data.http.jwks: Reading...
aws_cognito_user_pool_client.web: Creating...
aws_cognito_user_pool_client.web: Creation complete after 0s [id=4jddnmle73rq1uij9ru634nkno]
aws_ssm_parameter.client_id: Creating...
aws_cognito_managed_login_branding.web: Creating...
aws_ssm_parameter.issuer: Creation complete after 0s [id=/todo/prod/cognito_issuer]
aws_ssm_parameter.client_id: Creation complete after 0s [id=/todo/prod/cognito_client_id]
aws_cognito_managed_login_branding.web: Creation complete after 0s
data.http.jwks: Read complete after 1s [id=https://cognito-idp.ap-southeast-1.amazonaws.com/ap-southeast-1_Gz8ZfFYIp/.well-known/jwks.json]
aws_ssm_parameter.jwks: Creating...
aws_ssm_parameter.jwks: Creation complete after 0s [id=/todo/prod/cognito_jwks]
aws_cognito_user_pool_domain.todo: Creation complete after 1s [id=todo-lab-zz48zk]
aws_ssm_parameter.login_domain: Creating...
aws_ssm_parameter.login_domain: Creation complete after 0s [id=/todo/prod/cognito_domain]
Apply complete! Resources: 9 added, 0 changed, 0 destroyed.
Outputs:
client_id = "4jddnmle73rq1uij9ru634nkno"
issuer = "https://cognito-idp.ap-southeast-1.amazonaws.com/ap-southeast-1_Gz8ZfFYIp"
login_domain = "https://todo-lab-zz48zk.auth.ap-southeast-1.amazoncognito.com"
user_pool_id = "ap-southeast-1_Gz8ZfFYIp"
```

Cả chín tài nguyên tạo xong trong vài giây. Đọc lại cấu hình bằng CLI để chắc mọi tham số đã vào đúng chỗ:

```text
$ aws cognito-idp describe-user-pool --user-pool-id $POOL --query "UserPool.{Tier:UserPoolTier,UsernameAttributes:UsernameAttributes,AutoVerified:AutoVerifiedAttributes,Password:Policies.PasswordPolicy,Email:EmailConfiguration.EmailSendingAccount,MFA:MfaConfiguration,Users:EstimatedNumberOfUsers}"
{
    "Tier": "ESSENTIALS",
    "UsernameAttributes": [
        "email"
    ],
    "AutoVerified": [
        "email"
    ],
    "Password": {
        "MinimumLength": 12,
        "RequireUppercase": true,
        "RequireLowercase": true,
        "RequireNumbers": true,
        "RequireSymbols": false,
        "TemporaryPasswordValidityDays": 7
    },
    "Email": "COGNITO_DEFAULT",
    "MFA": "OFF",
    "Users": 0
}
$ aws cognito-idp describe-user-pool-client --user-pool-id $POOL --client-id $CLIENT --query "UserPoolClient.{Secret:ClientSecret,Flows:AllowedOAuthFlows,Scopes:AllowedOAuthScopes,Callback:CallbackURLs,AuthFlows:ExplicitAuthFlows,Access:AccessTokenValidity,Id:IdTokenValidity,Refresh:RefreshTokenValidity,Units:TokenValidityUnits,AuthSession:AuthSessionValidity,PreventUserExistenceErrors:PreventUserExistenceErrors}"
{
    "Secret": null,
    "Flows": [
        "code"
    ],
    "Scopes": [
        "email",
        "openid"
    ],
    "Callback": [
        "https://todo.example.com/"
    ],
    "AuthFlows": [
        "ALLOW_REFRESH_TOKEN_AUTH",
        "ALLOW_USER_PASSWORD_AUTH",
        "ALLOW_USER_SRP_AUTH"
    ],
    "Access": 60,
    "Id": 60,
    "Refresh": 30,
    "Units": {
        "AccessToken": "minutes",
        "IdToken": "minutes",
        "RefreshToken": "days"
    },
    "AuthSession": 3,
    "PreventUserExistenceErrors": "ENABLED"
}
```

`AuthSession: 3` là số phút một phiên đăng nhập nhiều bước (ví dụ đang chờ nhập mã MFA) còn hiệu lực. `Users: 0` vì chưa có ai. Nếu bạn muốn tạo bằng CLI thay cho Terraform, các lệnh tương ứng là `create-user-pool`, `create-user-pool-client`, `create-user-pool-domain` và `create-managed-login-branding`. Có một điểm cần nhớ: app client tạo bằng API hay SDK chưa dùng được managed login cho tới khi có branding style. Console tự tạo branding, còn Terraform phải khai báo `aws_cognito_managed_login_branding` như trên.

#### 4. Người dùng và token

##### 4.1. Tạo người dùng

Người dùng có hai cách vào user pool: tự đăng ký (`sign-up`, hoặc nút **Create an account** trên trang đăng nhập), hoặc admin tạo cho họ. Thử tự đăng ký bằng CLI với mật khẩu ngắn trước, để thấy password policy hoạt động:

```text
$ aws cognito-idp sign-up --client-id $CLIENT --username lan@example.com --password "abc12345"

aws: [ERROR]: An error occurred (InvalidPasswordException) when calling the SignUp operation: Password did not conform with policy: Password not long enough
```

Mật khẩu `abc12345` có 8 ký tự, thiếu chữ hoa và chưa tới 12 ký tự theo policy, nên Cognito từ chối ngay. Với mật khẩu đạt policy, `sign-up` sẽ tạo người dùng ở trạng thái `UNCONFIRMED` và gửi mã xác minh tới email; người dùng nhập mã (`confirm-sign-up`) thì mới đăng nhập được. Lab dùng email `@example.com` không nhận được thư, nên ta tạo người dùng bằng lệnh admin, đánh dấu email đã xác minh và không gửi thư mời (`--message-action SUPPRESS`):

```text

$ aws cognito-idp admin-create-user --user-pool-id $POOL --username lan@example.com \
    --user-attributes Name=email,Value=lan@example.com Name=email_verified,Value=true \
    --message-action SUPPRESS --query "User.{Username:Username,Status:UserStatus,Attributes:Attributes}"
{
    "Username": "099ab58c-d0b1-70ee-9501-50543c66953a",
    "Status": "FORCE_CHANGE_PASSWORD",
    "Attributes": [
        {
            "Name": "email",
            "Value": "lan@example.com"
        },
        {
            "Name": "email_verified",
            "Value": "true"
        },
        {
            "Name": "sub",
            "Value": "099ab58c-d0b1-70ee-9501-50543c66953a"
        }
    ]
}
$ aws cognito-idp admin-set-user-password --user-pool-id $POOL --username lan@example.com --password "$PW" --permanent
(không in gì: thành công)
$ aws cognito-idp admin-get-user --user-pool-id $POOL --username lan@example.com --query "{Username:Username,Status:UserStatus,Enabled:Enabled}"
{
    "Username": "099ab58c-d0b1-70ee-9501-50543c66953a",
    "Status": "CONFIRMED",
    "Enabled": true
}
```

`Username` là một UUID, trùng với thuộc tính `sub`, vì user pool dùng email làm định danh đăng nhập. `sub` không bao giờ đổi, kể cả khi người dùng đổi email, nên đó là giá trị API sẽ dùng làm owner của todo. Người dùng admin tạo nằm ở `FORCE_CHANGE_PASSWORD`: lần đăng nhập đầu họ phải đặt mật khẩu mới. `admin-set-user-password --permanent` đặt luôn mật khẩu cố định, chuyển người dùng sang `CONFIRMED`. Mật khẩu nằm trong biến `$PW`, không gõ thẳng trên dòng lệnh. Tôi tạo thêm `minh@example.com` cùng cách để có người dùng thứ hai.

##### 4.2. Đăng nhập và đọc token

`initiate-auth` với luồng `USER_PASSWORD_AUTH` gửi email và mật khẩu lên Cognito, nhận về ba token. Luồng này chỉ để thử bằng CLI; frontend sẽ đăng nhập qua trang managed login ở mục 6.

```text
$ aws cognito-idp initiate-auth --client-id $CLIENT --auth-flow USER_PASSWORD_AUTH \
    --auth-parameters USERNAME=lan@example.com,PASSWORD="$PW" > tok-lan.json
$ jq "{ExpiresIn: .AuthenticationResult.ExpiresIn, TokenType: .AuthenticationResult.TokenType, IdToken: (.AuthenticationResult.IdToken|length), AccessToken: (.AuthenticationResult.AccessToken|length), RefreshToken: (.AuthenticationResult.RefreshToken|length)}" tok-lan.json
{
  "ExpiresIn": 3600,
  "TokenType": "Bearer",
  "IdToken": 1142,
  "AccessToken": 1134,
  "RefreshToken": 1868
}
$ jq -r .AuthenticationResult.IdToken tok-lan.json | python3 jwt-show.py
header : {"kid": "3Bx702rjiDcz8+EtUPDAYyIhwzqQDm2B5muOrn3muk8=", "alg": "RS256"}
payload: {
  "sub": "099ab58c-d0b1-70ee-9501-50543c66953a",
  "email_verified": true,
  "amr": [
    "pwd"
  ],
  "iss": "https://cognito-idp.ap-southeast-1.amazonaws.com/ap-southeast-1_Gz8ZfFYIp",
  "cognito:username": "099ab58c-d0b1-70ee-9501-50543c66953a",
  "origin_jti": "486720fc-2f02-4cc9-be9c-6b1becc8e79d",
  "aud": "4jddnmle73rq1uij9ru634nkno",
  "acr": "urn:cognito:loa:1",
  "event_id": "7c1f1dcd-a23e-43fd-9312-5c310f8c2b15",
  "token_use": "id",
  "auth_time": "1797228486 (13:08:06)",
  "exp": "1797232086 (14:08:06)",
  "iat": "1797228486 (13:08:06)",
  "jti": "28e857d5-e34e-4cc6-9a62-ecfd107658b0",
  "email": "lan@example.com"
}
signature: 256 byte
$ jq -r .AuthenticationResult.AccessToken tok-lan.json | python3 jwt-show.py
header : {"kid": "5BVVH66J8Y2cmA5fWTQAOO2PQRYtgV21Ngr0mc7fYzI=", "alg": "RS256"}
payload: {
  "sub": "099ab58c-d0b1-70ee-9501-50543c66953a",
  "amr": [
    "pwd"
  ],
  "iss": "https://cognito-idp.ap-southeast-1.amazonaws.com/ap-southeast-1_Gz8ZfFYIp",
  "client_id": "4jddnmle73rq1uij9ru634nkno",
  "origin_jti": "486720fc-2f02-4cc9-be9c-6b1becc8e79d",
  "acr": "urn:cognito:loa:1",
  "event_id": "7c1f1dcd-a23e-43fd-9312-5c310f8c2b15",
  "token_use": "access",
  "scope": "aws.cognito.signin.user.admin",
  "auth_time": "1797228486 (13:08:06)",
  "exp": "1797232086 (14:08:06)",
  "iat": "1797228486 (13:08:06)",
  "jti": "d65ebb18-f512-4591-8a91-812003941ab2",
  "username": "099ab58c-d0b1-70ee-9501-50543c66953a"
}
signature: 256 byte
$ jq -r .AuthenticationResult.RefreshToken tok-lan.json | cut -c1-20
eyJjdHkiOiJKV1QiLCJl...
```

Script `jwt-show.py` chỉ giải mã base64url hai phần đầu của token, không kiểm chữ ký, nên ai có token cũng đọc được nội dung. JWT **không mã hoá dữ liệu**, nó chỉ chống sửa: đừng đặt thứ gì bí mật vào claim.

Ba token có ba việc khác nhau:

| Token | Dùng để | Ai đọc | Claim đáng chú ý |
|---|---|---|---|
| ID token (`token_use: id`) | Cho frontend biết người dùng là ai: email, tên... | Frontend | `aud` là client id, có `email`, `email_verified` |
| Access token (`token_use: access`) | Gửi cho API để được phép gọi | API | `client_id`, `scope`, `username`; không có email |
| Refresh token | Lấy ID token và access token mới khi hai token kia hết hạn | Chỉ gửi lại cho Cognito | Là JWE (JWT đã mã hoá, header `"alg":"RSA-OAEP"`), không đọc được nội dung |

Các claim chung: `iss` là địa chỉ user pool, `sub` là id người dùng, `iat` lúc phát, `exp` lúc hết hạn (đúng 60 phút sau, theo `access_token_validity`), `kid` trong header cho biết khoá nào trong JWKS đã ký token. Hai token dùng hai `kid` khác nhau: user pool có hai khoá ký, một cho ID token, một cho access token.

##### 4.3. Sai mật khẩu và email không tồn tại

```text
$ aws cognito-idp initiate-auth --client-id $CLIENT --auth-flow USER_PASSWORD_AUTH \
    --auth-parameters USERNAME=lan@example.com,PASSWORD=SaiMatKhau12345

aws: [ERROR]: An error occurred (NotAuthorizedException) when calling the InitiateAuth operation: Incorrect username or password.
$ aws cognito-idp initiate-auth --client-id $CLIENT --auth-flow USER_PASSWORD_AUTH \
    --auth-parameters USERNAME=khongco@example.com,PASSWORD=SaiMatKhau12345

aws: [ERROR]: An error occurred (NotAuthorizedException) when calling the InitiateAuth operation: Incorrect username or password.
```

Hai lỗi giống hệt nhau. Đó là tác dụng của `prevent_user_existence_errors = "ENABLED"`: kẻ dò tìm không phân biệt được "email này có tài khoản, sai mật khẩu" với "email này không có tài khoản".

##### 4.4. Thời hạn token đặt được tới đâu

Tôi thử đổi thời hạn token trên app client của user pool tạo bằng console (trước khi xoá nó) để tìm giới hạn:

```text
$ ... --access-token-validity 4 --id-token-validity 60 --refresh-token-validity 5 --token-validity-units AccessToken=minutes,IdToken=minutes,RefreshToken=days
aws: [ERROR]: An error occurred (InvalidParameterException) when calling the UpdateUserPoolClient operation: Invalid range for token validity.
$ ... --access-token-validity 2 --id-token-validity 60 --refresh-token-validity 5 --token-validity-units AccessToken=days,IdToken=minutes,RefreshToken=days
aws: [ERROR]: An error occurred (InvalidParameterException) when calling the UpdateUserPoolClient operation: Invalid range for token validity.
$ ... --access-token-validity 60 --id-token-validity 60 --refresh-token-validity 3651 --token-validity-units AccessToken=minutes,IdToken=minutes,RefreshToken=days
aws: [ERROR]: An error occurred (InvalidParameterException) when calling the UpdateUserPoolClient operation: Invalid range for token validity.
$ ... --access-token-validity 60 --id-token-validity 60 --refresh-token-validity 59 --token-validity-units AccessToken=minutes,IdToken=minutes,RefreshToken=minutes
aws: [ERROR]: An error occurred (InvalidParameterException) when calling the UpdateUserPoolClient operation: Invalid range for token validity.
$ ... --access-token-validity 5 --id-token-validity 60 --refresh-token-validity 60 --token-validity-units AccessToken=minutes,IdToken=minutes,RefreshToken=minutes
todo-console-web
$ ... --access-token-validity 1 --id-token-validity 60 --refresh-token-validity 10 --token-validity-units AccessToken=days,IdToken=minutes,RefreshToken=years
aws: [ERROR]: An error occurred (InvalidParameterException) when calling the UpdateUserPoolClient operation: 1 validation error detected: Value 'years' at 'tokenValidityUnits.refreshToken' failed to satisfy constraint: Member must satisfy enum value set: [hours, days, minutes, seconds]
$ ... --access-token-validity 1 --id-token-validity 60 --refresh-token-validity 3650 --token-validity-units AccessToken=days,IdToken=minutes,RefreshToken=days
todo-console-web
$ ... --access-token-validity 24 --id-token-validity 60 --refresh-token-validity 30 --token-validity-units AccessToken=hours,IdToken=minutes,RefreshToken=minutes
aws: [ERROR]: An error occurred (InvalidParameterException) when calling the UpdateUserPoolClient operation: Invalid range for token validity.
```

Kết quả: access token và ID token sống từ 5 phút tới 1 ngày; refresh token từ 60 phút tới 3650 ngày (10 năm). Đơn vị chỉ có `seconds`, `minutes`, `hours`, `days`.

##### 4.5. Đăng xuất thì token ra sao

`global-sign-out` đăng xuất người dùng khỏi mọi thiết bị:

```text
$ aws cognito-idp get-user --access-token $MINH --query "UserAttributes[?Name==\`email\`].Value" --output text
minh@example.com
$ aws cognito-idp global-sign-out --access-token $MINH
(không in gì: thành công)
$ aws cognito-idp get-user --access-token $MINH --query "UserAttributes[?Name==\`email\`].Value" --output text

aws: [ERROR]: An error occurred (NotAuthorizedException) when calling the GetUser operation: Access Token has been revoked
$ aws cognito-idp initiate-auth --client-id $CLIENT --auth-flow REFRESH_TOKEN_AUTH --auth-parameters REFRESH_TOKEN=$MINH_REFRESH
aws: [ERROR]: An error occurred (NotAuthorizedException) when calling the InitiateAuth operation: Refresh Token has been revoked
```

Sau khi đăng xuất, Cognito từ chối cả access token lẫn refresh token cũ khi chúng được gửi tới **Cognito**. Phần quan trọng nằm ở mục 5.5: API tự kiểm tra token sẽ trả lời khác.

#### 5. API kiểm tra JWT

##### 5.1. Kiểm tra những gì

Khi một request mang header `Authorization: Bearer <token>`, API phải trả lời được năm câu hỏi trước khi tin token:

1. **Chữ ký có đúng không?** Token phải được ký bằng một khoá trong JWKS của user pool. Đây là bước quan trọng nhất: thiếu nó, ai cũng tự viết được một token với `sub` của người khác.
2. **Có đúng user pool không?** `iss` phải là địa chỉ user pool của ta, không phải một user pool khác (của người khác cũng phát token ký hợp lệ).
3. **Có đúng loại token không?** `token_use` phải là `access`. ID token dành cho frontend, không phải giấy phép gọi API.
4. **Có đúng app client không?** `client_id` phải là app client của todo, phòng khi user pool có nhiều app client với quyền khác nhau.
5. **Còn hạn không?** `exp` phải lớn hơn thời điểm hiện tại.

Thực tế bạn nên dùng thư viện cho việc này: `aws-jwt-verify` (Node.js), `PyJWT` hay `python-jose` (Python). Todo API từ Bài 4 chỉ dùng thư viện chuẩn, và chữ ký RS256 kiểm được bằng vài dòng, nên ta viết thẳng để thấy bên trong không có gì bí ẩn.

##### 5.2. Code

App v6 đọc ba parameter `COGNITO_*` cùng với JWKS từ Parameter Store lúc khởi động (cơ chế của Bài 34: `/todo/prod/cognito_issuer` thành biến `COGNITO_ISSUER`). Phần kiểm tra token:

```python
# Bài 36: kiểm tra access token (JWT) do Cognito phát, chỉ bằng thư viện chuẩn.
# JWT gồm 3 phần base64url nối bằng dấu chấm: header.payload.chữ_ký. Cognito ký bằng
# RS256 (RSA + SHA-256); khoá công khai để kiểm chữ ký nằm trong JWKS của user pool.
COGNITO_ISSUER = os.environ.get("COGNITO_ISSUER")
COGNITO_CLIENT_ID = os.environ.get("COGNITO_CLIENT_ID")
COGNITO_DOMAIN = os.environ.get("COGNITO_DOMAIN")
JWKS = {k["kid"]: k for k in json.loads(os.environ.get("COGNITO_JWKS", '{"keys": []}'))["keys"]}
SHA256_PREFIX = bytes.fromhex("3031300d060960864801650304020105000420")  # DigestInfo của SHA-256


class AuthError(Exception):
    pass


def b64url(s):
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def verify_jwt(token):
    """Trả về claims nếu token hợp lệ, ngược lại raise AuthError."""
    try:
        h64, p64, s64 = token.split(".")
        header, claims, sig = json.loads(b64url(h64)), json.loads(b64url(p64)), b64url(s64)
    except ValueError:
        raise AuthError("token không đúng dạng JWT")
    key = JWKS.get(header.get("kid"))
    if header.get("alg") != "RS256" or key is None:
        raise AuthError("không biết key đã ký token này")
    # Kiểm chữ ký RSA (PKCS#1 v1.5): sig^e mod n phải bằng khối đệm chứa SHA-256 của header.payload
    n, e = int.from_bytes(b64url(key["n"]), "big"), int.from_bytes(b64url(key["e"]), "big")
    size = (n.bit_length() + 7) // 8
    digest = hashlib.sha256(f"{h64}.{p64}".encode()).digest()
    expected = (b"\x00\x01" + b"\xff" * (size - 3 - len(SHA256_PREFIX) - len(digest)) + b"\x00"
                + SHA256_PREFIX + digest)
    if len(sig) != size or not hmac.compare_digest(
            pow(int.from_bytes(sig, "big"), e, n).to_bytes(size, "big"), expected):
        raise AuthError("chữ ký không hợp lệ")
    # Chữ ký đúng mới đọc tới nội dung: đúng user pool, đúng loại token, đúng app client, còn hạn
    if claims.get("iss") != COGNITO_ISSUER:
        raise AuthError("token của user pool khác")
    if claims.get("token_use") != "access":
        raise AuthError("cần access token, không phải ID token")
    if claims.get("client_id") != COGNITO_CLIENT_ID:
        raise AuthError("token của app client khác")
    if claims.get("exp", 0) < time.time():
        raise AuthError("token đã hết hạn")
    return claims
```

Chữ ký RS256 là một số `sig`. Lấy `sig` mũ `e` modulo `n` (hai số trong khoá công khai) phải ra đúng một khối đệm cố định theo chuẩn PKCS#1 v1.5, kết thúc bằng SHA-256 của chuỗi `header.payload`. Sửa một ký tự trong payload thì SHA-256 đổi, khối tính ra không còn khớp, và không ai tính được chữ ký mới nếu không có khoá bí mật nằm trong Cognito. `hmac.compare_digest` so sánh trong thời gian không đổi, để không lộ thông tin qua thời gian trả lời.

Handler dùng `verify_jwt` qua một hàm nhỏ, trả claims hoặc trả luôn 401:

```python
    def current_user(self):
        """Claims của người gọi, hoặc None sau khi đã trả 401. Chưa bật Cognito thì dùng owner chung."""
        if not COGNITO_ISSUER:
            return {"sub": OWNER}
        auth = self.headers.get("Authorization", "")
        if not auth.startswith("Bearer "):
            self.send_json(401, {"error": "cần đăng nhập"}, {"WWW-Authenticate": "Bearer"})
            return None
        try:
            return verify_jwt(auth[len("Bearer "):])
        except AuthError as e:
            self.send_json(401, {"error": str(e)}, {"WWW-Authenticate": 'Bearer error="invalid_token"'})
            return None
```

Sau đó mỗi route dùng `user["sub"]` làm owner. `GET /api/todos` gọi `list_todos(user["sub"])`, Query DynamoDB theo partition key `owner = sub` (từ Bài 32 bảng đã có `owner` là partition key, nên mỗi người dùng là một partition). `POST /api/todos` ghi todo với owner đó. Ở POST, API đọc hết body rồi mới kiểm token, để khi trả 401 sớm thì phần body chưa đọc không bị bỏ lại trên kết nối keep-alive. Header `WWW-Authenticate: Bearer` trong câu trả lời 401 là cách chuẩn (RFC 6750) báo cho client biết API cần bearer token.

Hai route mới không cần đăng nhập: `/api/auth-config` trả domain đăng nhập và client id để frontend dựng link (hai giá trị này công khai, ai mở trang đăng nhập cũng thấy trên URL), và `/api/me` trả vài claim của người đang gọi. Khi không có `COGNITO_ISSUER`, app chạy như cũ với owner `public`, nên vẫn chạy được trên máy không có Cognito.

Trước khi deploy, tôi chạy thử app trên máy với JWKS thật và token của `lan`:

```text
$ curl -s -w ' [%{http_code}]\n' localhost:8765/api/me
{"error": "cần đăng nhập"} [401]
$ curl -s -w ' [%{http_code}]\n' -H "Authorization: Bearer $ACCESS" localhost:8765/api/me
{"sub": "099ab58c-d0b1-70ee-9501-50543c66953a", "username": "099ab58c-d0b1-70ee-9501-50543c66953a", "scope": "aws.cognito.signin.user.admin", "exp": 1797232086} [200]
$ curl -s -w ' [%{http_code}]\n' -H "Authorization: Bearer $ID_TOKEN" localhost:8765/api/me
{"error": "cần access token, không phải ID token"} [401]
$ curl -s -w ' [%{http_code}]\n' -H "Authorization: Bearer $TAMPERED" localhost:8765/api/me   # đổi sub trong payload
{"error": "chữ ký không hợp lệ"} [401]
$ curl -s -w ' [%{http_code}]\n' -H "Authorization: Bearer abc" localhost:8765/api/me
{"error": "token không đúng dạng JWT"} [401]
```

##### 5.3. Deploy

`infra/asg` không cần sửa gì ngoài `app_version = "v6"` trong `terraform.tfvars`: user data nhúng `api/app.py` mới, còn IAM role của máy đã có quyền đọc cả nhánh `/todo/prod/*` từ Bài 34, gồm cả bốn parameter Cognito mới. Trong lab này tôi dựng lại toàn bộ stack (lần trước đã destroy ở Bài 35) nên plan là tạo mới:

```bash
terraform -chdir=infra/asg apply     # Plan: 24 to add
terraform -chdir=infra/web apply     # Plan: 23 to add, frontend v4 ở mục 6
```

Nếu stack đang chạy, đổi `app_version` sẽ tạo launch template version mới và instance refresh thay lần lượt hai máy như Bài 18.

##### 5.4. Gọi API qua CloudFront

Hai người dùng, mỗi người thêm một todo, rồi mỗi người đọc danh sách của mình. `$LAN` và `$MINH` là access token, `$LAN_ID` là ID token của `lan`:

```text
$ curl -s $API/api/info | jq "{version, auth}"
{
  "version": "v6",
  "auth": "cognito"
}
$ curl -s $API/api/auth-config
{"login_domain": "https://todo-lab-zz48zk.auth.ap-southeast-1.amazoncognito.com", "client_id": "4jddnmle73rq1uij9ru634nkno"} [HTTP 200]
$ curl -s $API/api/todos
{"error": "cần đăng nhập"} [HTTP 401]
$ curl -s -H "Authorization: Bearer $LAN" $API/api/me
{"sub": "099ab58c-d0b1-70ee-9501-50543c66953a", "username": "099ab58c-d0b1-70ee-9501-50543c66953a", "scope": "aws.cognito.signin.user.admin", "exp": 1797232580} [HTTP 200]
$ curl -s -X POST -H "Authorization: Bearer $LAN" -H "Content-Type: application/json" -d '{"title":"Mua sữa"}' $API/api/todos
{"id": "1797228984411-16df63", "title": "Mua sữa", "created_at": 1797228984} [HTTP 201]
$ curl -s -X POST -H "Authorization: Bearer $MINH" -H "Content-Type: application/json" -d '{"title":"Đặt vé tàu"}' $API/api/todos
{"id": "1797228984573-290d3e", "title": "Đặt vé tàu", "created_at": 1797228984} [HTTP 201]
$ curl -s -H "Authorization: Bearer $LAN" $API/api/todos
[{"id": "1797228984411-16df63", "title": "Mua sữa", "created_at": 1797228984}] [HTTP 200]
$ curl -s -H "Authorization: Bearer $MINH" $API/api/todos
[{"id": "1797228984573-290d3e", "title": "Đặt vé tàu", "created_at": 1797228984}] [HTTP 200]
$ curl -s -H "Authorization: Bearer $LAN_ID" $API/api/todos     # ID token thay cho access token
{"error": "cần access token, không phải ID token"} [HTTP 401]
```

Mỗi người chỉ thấy todo của mình, và ID token bị từ chối đúng như thiết kế. Một chi tiết của CloudFront: behavior `/api/*` từ Bài 27 dùng origin request policy `AllViewerExceptHostHeader`, chuyển mọi header của trình duyệt tới ALB trừ `Host`, nên header `Authorization` tới được app với cả GET lẫn POST. Nếu bạn dùng một origin request policy tự chọn danh sách header, phải thêm `Authorization`, nếu không API sẽ chỉ thấy request không có token và trả 401.

Trong DynamoDB, owner giờ là `sub` của từng người:

```text
$ aws dynamodb scan --table-name todos --projection-expression "#o, title" --expression-attribute-names "{\"#o\":\"owner\"}" --query "Items[].[owner.S, title.S]" --output text
89daa55c-90b1-705e-7621-1d8cad12f851	Đặt vé tàu
099ab58c-d0b1-70ee-9501-50543c66953a	Mua sữa
099ab58c-d0b1-70ee-9501-50543c66953a	Nộp báo cáo tuần
```

##### 5.5. Token đã thu hồi vẫn qua được API

Ở mục 4.5, `minh` đã `global-sign-out` và Cognito từ chối access token cũ. Gửi chính token đó cho todo API:

```text
$ curl -s -H "Authorization: Bearer $MINH_OLD" $API/api/todos     # access token đã bị global-sign-out
[{"id": "1797228984573-290d3e", "title": "Đặt vé tàu", "created_at": 1797228984}] [HTTP 200]
```

API vẫn chấp nhận. Kiểm tra JWT bằng chữ ký là kiểm tra **tại chỗ**: API không hỏi Cognito, nên không biết token đã bị thu hồi. Token vẫn hợp lệ với API cho tới `exp`, tối đa 60 phút với cấu hình này. Đây là đánh đổi chung của JWT: nhanh, không phụ thuộc Cognito khi chạy, đổi lại phải chấp nhận một khoảng trễ khi thu hồi. Cách giảm rủi ro: để access token sống ngắn (5–15 phút cho dữ liệu nhạy cảm) và để refresh token, thứ Cognito kiểm tra mỗi lần dùng, gánh phần "nhớ đăng nhập". API nào cần biết ngay lập tức thì phải gọi Cognito (`GetUser`) cho mỗi request, chậm hơn và tốn quota.

#### 6. Frontend đăng nhập bằng managed login

##### 6.1. Vì sao là authorization code + PKCE

Frontend là JavaScript chạy trên trình duyệt, không giữ được bí mật nào. Luồng OAuth phù hợp là **authorization code với PKCE**: frontend chuyển người dùng sang trang của Cognito, nhận lại một `code` dùng một lần, rồi đổi `code` lấy token. Nếu kẻ xấu chặn được `code` trên đường quay về (qua lịch sử trình duyệt, log, một extension), họ vẫn không đổi được ra token, vì Cognito đòi `code_verifier`, chuỗi ngẫu nhiên chỉ trang gốc biết. Lúc bắt đầu, trang chỉ gửi `code_challenge`, tức SHA-256 của `code_verifier`, và không ai tính ngược được từ challenge ra verifier. Tham số `state` chống CSRF (cross-site request forgery): trang chỉ nhận `code` nếu `state` trả về khớp với giá trị nó đã tạo. Luồng cũ `implicit` trả token thẳng trên URL và không còn được khuyên dùng.

##### 6.2. Code

Frontend v4 thêm nút đăng nhập và đăng xuất vào `web/frontend/assets/app.js`. Bước 1, chuyển sang trang đăng nhập:

```javascript
// Bước 1: chuyển sang trang đăng nhập của Cognito, kèm code_challenge (PKCE).
async function login() {
  const cfg = await authConfig();
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const state = b64url(crypto.getRandomValues(new Uint8Array(16)));
  const challenge = b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  sessionStorage.setItem("pkce", JSON.stringify({ verifier, state }));
  const q = new URLSearchParams({
    response_type: "code", client_id: cfg.client_id, redirect_uri: redirectUri,
    scope: "openid email", state, code_challenge_method: "S256", code_challenge: challenge,
  });
  location.assign(`${cfg.login_domain}/oauth2/authorize?${q}`);
}
```

Bước 2, khi Cognito chuyển về với `?code=...`, đổi code lấy token ở endpoint `/oauth2/token`. Endpoint này cho phép gọi từ trình duyệt (CORS), và vì app client không có secret nên chỉ cần `client_id` cùng `code_verifier`:

```javascript
// Bước 2: Cognito quay lại trang này với ?code=...; đổi code lấy token ở /oauth2/token.
async function finishLogin(params) {
  const saved = JSON.parse(sessionStorage.getItem("pkce") || "{}");
  sessionStorage.removeItem("pkce");
  history.replaceState(null, "", "/"); // xoá code khỏi thanh địa chỉ
  if (params.get("state") !== saved.state) throw new Error("state không khớp, bỏ qua lần đăng nhập này");
  const cfg = await authConfig();
  const res = await fetch(`${cfg.login_domain}/oauth2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code", client_id: cfg.client_id, code: params.get("code"),
      redirect_uri: redirectUri, code_verifier: saved.verifier,
    }),
  });
  if (!res.ok) throw new Error(`đổi code lấy token thất bại: HTTP ${res.status}`);
  sessionStorage.setItem("tokens", JSON.stringify(await res.json()));
  location.reload();
}
```

Mọi lần gọi API thêm header `Authorization`:

```javascript
async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (tokens) headers.Authorization = `Bearer ${tokens.access_token}`;
  const res = await fetch(path, { ...options, headers });
  if (res.status === 401) { // token hết hạn hoặc bị từ chối: xoá và đăng nhập lại
    sessionStorage.removeItem("tokens");
    throw new Error("phiên đăng nhập đã hết, hãy đăng nhập lại");
  }
  if (!res.ok) throw new Error(`${options.method || "GET"} ${path}: HTTP ${res.status}`);
  return res.json();
}
```

Token nằm trong `sessionStorage`: mất khi đóng tab, mỗi tab đăng nhập riêng. Chỗ cất token trên trình duyệt luôn là một đánh đổi. `localStorage` sống lâu hơn nhưng script nào chạy được trên trang (ví dụ qua lỗ hổng XSS) cũng đọc được; giữ token trong bộ nhớ an toàn hơn nhưng tải lại trang là mất. Cách chặt hơn nữa là để backend giữ token và chỉ đưa cho trình duyệt một cookie `HttpOnly`. Với todo app, `sessionStorage` là đủ.

##### 6.3. Thử trên trình duyệt

Deploy frontend bằng `terraform -chdir=infra/web apply` như Bài 26 (Terraform tải các file đã đổi lên S3). Trang chưa đăng nhập vẫn gọi `/api/info` (không cần token) nhưng không tải danh sách todo:

![Trang todo khi chưa đăng nhập](/assets/images/post_259/web-01-logged-out.jpg)

Bấm **Đăng nhập**, trình duyệt sang `https://todo-lab-zz48zk.auth.ap-southeast-1.amazoncognito.com/login?...`, trang managed login với giao diện mặc định. Có sẵn **Forgot your password?** và **Create an account** (vì self-registration đang bật):

![Trang managed login của Cognito](/assets/images/post_259/web-02-managed-login.jpg)

Đăng nhập bằng `lan@example.com`, Cognito chuyển về `https://todo.example.com/?code=...&state=...`, trang đổi code lấy token, xoá `code` khỏi thanh địa chỉ rồi tải lại. Danh sách chỉ có todo của `lan`: "Mua sữa" thêm bằng curl ở mục 5.4 và "Nộp báo cáo tuần" vừa thêm trên giao diện. Todo "Đặt vé tàu" của `minh` không xuất hiện:

![Trang todo sau khi đăng nhập](/assets/images/post_259/web-03-logged-in.jpg)

Kiểm tra `sessionStorage` trong DevTools (chỉ in tên các khoá, không in token):

```text
> const t = JSON.parse(sessionStorage.getItem("tokens"));
> ({ keys: Object.keys(t), expires_in: t.expires_in, token_type: t.token_type, pkceLeft: sessionStorage.getItem("pkce") })
{ keys: ["access_token", "expires_in", "id_token", "refresh_token", "token_type"],
  expires_in: 3600, token_type: "Bearer", pkceLeft: null }
```

`pkce` đã bị xoá ngay sau khi dùng: mỗi `code_verifier` chỉ dùng một lần. Frontend này chưa dùng refresh token; hết 60 phút, API trả 401 và người dùng bấm đăng nhập lại. Nếu trình duyệt còn phiên trên domain của Cognito (cookie của trang managed login), lần đó có thể không phải gõ lại mật khẩu.

#### 7. Identity pool: đổi token lấy credentials AWS

Todo app không cần identity pool, vì API tự gọi DynamoDB bằng IAM role của máy. Identity pool dành cho trường hợp **client gọi thẳng dịch vụ AWS**: app mobile tải ảnh thẳng lên S3, trình duyệt ghi sự kiện vào Kinesis, game lưu điểm vào DynamoDB... mà không qua backend của bạn. Client đổi token đăng nhập lấy credentials AWS tạm thời của một IAM role, quyền giới hạn đúng những gì role cho phép.

Tạo một identity pool chỉ nhận token từ user pool `todo-users`, không cho khách chưa đăng nhập:

```text
$ aws cognito-identity create-identity-pool --identity-pool-name todo_identities \
    --no-allow-unauthenticated-identities \
    --cognito-identity-providers ProviderName=cognito-idp.ap-southeast-1.amazonaws.com/$POOL,ClientId=$CLIENT,ServerSideTokenCheck=false \
    --identity-pool-tags Project=aws-lab
{
    "IdentityPoolId": "ap-southeast-1:2371f6a8-8795-426b-8d72-c38e0d1b0380",
    "IdentityPoolName": "todo_identities",
    "AllowUnauthenticatedIdentities": false,
    "CognitoIdentityProviders": [
        {
            "ProviderName": "cognito-idp.ap-southeast-1.amazonaws.com/ap-southeast-1_Gz8ZfFYIp",
            "ClientId": "4jddnmle73rq1uij9ru634nkno",
            "ServerSideTokenCheck": false
        }
    ],
    "IdentityPoolTags": {
        "Project": "aws-lab"
    }
}
```

Identity pool cần một IAM role cho người dùng đã đăng nhập. Trust policy chỉ cho dịch vụ `cognito-identity.amazonaws.com` assume role qua `AssumeRoleWithWebIdentity`, và chỉ khi `aud` là đúng identity pool này và người dùng đã xác thực (`amr` là `authenticated`). Thiếu điều kiện `aud`, identity pool của bất kỳ ai cũng assume được role của bạn. Quyền của role: chỉ đọc parameter `/todo/prod/notice`.

```text
$ cat trust-identity.json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Principal": {"Federated": "cognito-identity.amazonaws.com"},
    "Action": "sts:AssumeRoleWithWebIdentity",
    "Condition": {
      "StringEquals": {"cognito-identity.amazonaws.com:aud": "ap-southeast-1:2371f6a8-8795-426b-8d72-c38e0d1b0380"},
      "ForAnyValue:StringLike": {"cognito-identity.amazonaws.com:amr": "authenticated"}
    }
  }]
}
$ aws iam create-role --role-name todo-identity-auth --assume-role-policy-document file://trust-identity.json --tags Key=Project,Value=aws-lab --query Role.Arn --output text
arn:aws:iam::111122223333:role/todo-identity-auth
$ aws iam put-role-policy --role-name todo-identity-auth --policy-name notice-read --policy-document file://notice-read.json
(không in gì: thành công)
$ aws cognito-identity set-identity-pool-roles --identity-pool-id $IDPOOL --roles authenticated=arn:aws:iam::111122223333:role/todo-identity-auth
(không in gì: thành công)
```

Đổi ID token của `lan` lấy credentials, rồi dùng credentials đó gọi AWS:

```text
$ aws cognito-identity get-id --identity-pool-id $IDPOOL --logins cognito-idp.ap-southeast-1.amazonaws.com/$POOL=$ID_TOKEN
{ "IdentityId": "ap-southeast-1:dd873d90-5f92-cd05-1de9-17adec02239f" }
$ aws cognito-identity get-credentials-for-identity --identity-id $IDENTITY_ID --logins cognito-idp.ap-southeast-1.amazonaws.com/$POOL=$ID_TOKEN > creds.json
$ jq "{IdentityId, AccessKeyId: (.Credentials.AccessKeyId[0:4] + "..."), Expiration: .Credentials.Expiration}" creds.json
{
  "IdentityId": "ap-southeast-1:dd873d90-5f92-cd05-1de9-17adec02239f",
  "AccessKeyId": "ASIA...",
  "Expiration": "2026-12-14T14:11:47+07:00"
}
$ # dùng credentials vừa nhận (AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, AWS_SESSION_TOKEN)
$ aws sts get-caller-identity --query Arn --output text
arn:aws:sts::111122223333:assumed-role/todo-identity-auth/CognitoIdentityCredentials
$ aws ssm get-parameter --name /todo/prod/notice --query Parameter.Value --output text
Chào mừng tới todo API
$ aws ssm get-parameter --name /todo/prod/cognito_client_id --query Parameter.Value --output text

aws: [ERROR]: An error occurred (AccessDeniedException) when calling the GetParameter operation: User: arn:aws:sts::111122223333:assumed-role/todo-identity-auth/CognitoIdentityCredentials is not authorized to perform: ssm:GetParameter on resource: arn:aws:ssm:ap-southeast-1:111122223333:parameter/todo/prod/cognito_client_id because no identity-based policy allows the ssm:GetParameter action
$ aws cognito-identity get-id --identity-pool-id $IDPOOL --logins cognito-idp.ap-southeast-1.amazonaws.com/$POOL=$ACCESS_TOKEN

aws: [ERROR]: An error occurred (NotAuthorizedException) when calling the GetId operation: Invalid login token. Missing a required claim: aud
$ aws cognito-identity get-id --identity-pool-id $IDPOOL   # không có token

aws: [ERROR]: An error occurred (NotAuthorizedException) when calling the GetId operation: Unauthenticated access is not supported for this identity pool.
```

Đọc kết quả theo thứ tự:

- `get-id` cấp cho `lan` một **identity id** riêng trong identity pool. Identity id khác `sub` của user pool; trong policy, biến `${cognito-identity.amazonaws.com:sub}` là identity id này. Policy kiểu `arn:aws:s3:::bucket/users/${cognito-identity.amazonaws.com:sub}/*` cho mỗi người dùng một thư mục riêng trên S3 mà không cần backend.
- Credentials nhận được là của role `todo-identity-auth`, sống 1 giờ. Đọc `notice` được, đọc parameter khác bị từ chối, đúng như policy.
- Identity pool đòi **ID token** (có claim `aud`), không nhận access token. Ngược với API của ta ở mục 5, nơi chỉ access token được nhận.
- Không có token thì bị từ chối, vì identity pool tạo với `--no-allow-unauthenticated-identities`. Bật khách thì identity pool cấp credentials của một role thứ hai (unauthenticated role) cho cả người chưa đăng nhập, thường dùng cho app cho xem thử trước khi đăng ký.

Identity pool không giới hạn ở user pool: nó nhận token từ Google, Facebook, Apple, Amazon, SAML, OIDC, hoặc từ hệ thống đăng nhập riêng của bạn (developer authenticated identities). Đề thi hay dùng tình huống "app mobile, người dùng đăng nhập bằng Facebook, cần upload ảnh lên S3 an toàn": đáp án là identity pool cấp credentials tạm thời, không bao giờ là nhúng access key vào app.

Phần lab này đã xong, xoá identity pool và role:

```text
$ aws cognito-identity delete-identity-pool --identity-pool-id $IDPOOL
(không in gì: thành công)
$ aws iam delete-role-policy --role-name todo-identity-auth --policy-name notice-read
(không in gì: thành công)
$ aws iam delete-role --role-name todo-identity-auth
(không in gì: thành công)
$ aws cognito-identity list-identity-pools --max-results 10 --query "IdentityPools[].IdentityPoolName"
[]
```

#### 8. Những phần khác của Cognito hay gặp trong đề

**ALB tích hợp Cognito.** Listener HTTPS của ALB có action `authenticate-cognito`: ALB tự chuyển người dùng chưa đăng nhập sang trang của Cognito, tự đổi code lấy token, giữ phiên bằng cookie, rồi chuyển request tới target kèm header `x-amzn-oidc-identity`, `x-amzn-oidc-accesstoken` và `x-amzn-oidc-data` (claim của người dùng, ALB ký bằng khoá riêng của nó). App phía sau không phải viết code đăng nhập. Chỉ dùng được trên listener HTTPS. Hợp với ứng dụng web render ở server, không hợp với API cho SPA hay mobile gọi.

**API Gateway tích hợp Cognito.** REST API có **Cognito user pool authorizer**, HTTP API có **JWT authorizer**: API Gateway kiểm token trước khi request tới Lambda hay backend, đúng phần việc mục 5 tự làm bằng code. Bài 43 dùng tới.

**Đăng nhập bằng tài khoản ngoài (federation).** User pool liên kết được với Google, Facebook, Apple, Login with Amazon, và mọi nhà cung cấp SAML 2.0 hay OIDC (Okta, Microsoft Entra ID, Auth0...). Trang managed login hiện thêm nút cho từng nhà cung cấp; sau khi đăng nhập, người dùng có một bản ghi trong user pool và app vẫn nhận JWT của Cognito như thường. Đề thi: "nhân viên đăng nhập web app bằng tài khoản công ty (Active Directory qua SAML)" thì dùng user pool liên kết SAML.

**MFA.** Bật bằng `mfa_configuration` (`OFF`, `OPTIONAL`, `ON`), qua ứng dụng TOTP, SMS hoặc email. SMS cần cấu hình SNS và tốn phí theo tin.

**Lambda trigger.** User pool gọi Lambda ở các bước: trước khi đăng ký (chặn email lạ), sau khi xác nhận (ghi người dùng vào database riêng), trước khi phát token (thêm claim như vai trò), tự gửi email bằng nội dung riêng, chuyển người dùng từ hệ thống cũ khi họ đăng nhập lần đầu (user migration).

**Group.** Người dùng thuộc các group trong user pool; access token và ID token có claim `cognito:groups`, API dựa vào đó để phân quyền (ví dụ group `admin`). Group còn gắn được IAM role cho identity pool.

**Custom domain.** Thay `todo-lab-zz48zk.auth...amazoncognito.com` bằng `auth.example.com`. Chứng chỉ ACM phải ở `us-east-1`, giống CloudFront, vì Cognito phục vụ custom domain qua CloudFront.

**Threat protection (plan Plus).** Chấm điểm rủi ro từng lần đăng nhập (thiết bị lạ, vị trí lạ, IP xấu), đòi MFA hoặc chặn khi rủi ro cao, và chặn mật khẩu đã bị lộ trên Internet. Trước đây gọi là advanced security features.

#### 9. Kiểm tra: lab đã đúng chưa

Kiểm tra theo ba tầng như các bài trước. Tầng một đọc lại cấu hình:

| Kiểm tra | Lệnh | Kết quả đúng |
|---|---|---|
| Plan và định danh đăng nhập | `aws cognito-idp describe-user-pool` | `ESSENTIALS`, `email` |
| App client | `aws cognito-idp describe-user-pool-client` | Không có secret, chỉ luồng `code`, callback là trang todo |
| Domain đăng nhập | `aws cognito-idp describe-user-pool-domain` | `ACTIVE`, managed login version 2 |
| JWKS app đang dùng | So `kid` trong `/todo/prod/cognito_jwks` với JWKS thật của user pool | Trùng nhau |
| Terraform | `terraform -chdir=infra/auth plan` | `No changes` |

Tầng hai là hỏi AWS: với Cognito không có công cụ phân tích như Reachability Analyzer, phần "AWS nói gì" chính là các lỗi `NotAuthorizedException` đã thấy ở mục 4. Tầng ba thử thật qua CloudFront: không token, token của hai người, ID token, và token bị sửa. Script `check-36.sh` làm cả hai tầng:

```text
$ DOMAIN=example.com bash check-36.sh
PASS  1. user pool plan Essentials, đăng nhập bằng email
PASS  2. app client không có secret, chỉ luồng code, callback https://todo.example.com/
PASS  3. domain đăng nhập ACTIVE, dùng managed login
PASS  4. JWKS trong Parameter Store khớp JWKS đang dùng của user pool
PASS  5. gọi /api/todos không có token: 401
PASS  6. hai người dùng thấy hai danh sách khác nhau (Mua sữa,Nộp báo cáo tuần | Đặt vé tàu)
PASS  7. ID token bị từ chối (API chỉ nhận access token)
PASS  8. token bị sửa payload (đổi sub) bị từ chối vì sai chữ ký
Kết quả: 8 PASS, 0 FAIL
```

Kiểm tra 8 tạo một token giả bằng cách lấy access token thật của `lan`, đổi `sub` trong payload rồi giữ nguyên chữ ký. Đó chính là kiểu tấn công mà bước kiểm chữ ký chặn được: payload đổi thì chữ ký không còn khớp.

#### 10. Dọn tài nguyên

Bài 37 đặt WAF trước chính CloudFront và ALB này, và dùng tiếp app có đăng nhập, nên **giữ** `infra/auth`, `infra/asg`, `infra/web`, bảng `todos`, `infra/config` và endpoint SSM. Phần chỉ dùng trong bài này đã xoá ở trên: user pool tạo bằng console (mục 2), user pool thử `reset-test`, identity pool và role `todo-identity-auth` (mục 7). Kiểm tra không còn gì thừa:

```text
$ aws cognito-idp list-user-pools --max-results 10 --query "UserPools[].Name"
[
    "todo-users"
]
$ aws cognito-identity list-identity-pools --max-results 10 --query "IdentityPools[].IdentityPoolName"
[]
$ aws iam list-roles --query "Roles[?starts_with(RoleName, 'todo-identity')].RoleName"
[]
```

Nếu bạn dừng ở bài này, xoá theo thứ tự ngược với lúc tạo. `infra/auth` xoá cả user pool lẫn người dùng trong đó; không có thùng rác, không khôi phục được:

```bash
terraform -chdir=infra/web destroy
terraform -chdir=infra/asg destroy
terraform -chdir=infra/auth destroy
terraform -chdir=infra/config destroy
terraform -chdir=infra/dynamodb destroy
# tắt endpoint SSM: enable_ssm_endpoints = false trong infra/network/terraform.tfvars
terraform -chdir=infra/network apply
```

#### Tóm tắt

- Cognito có hai phần: **user pool** xác thực người dùng và phát JWT; **identity pool** đổi token lấy credentials AWS tạm thời của một IAM role.
- User pool mới mặc định ở plan Essentials, 10.000 MAU đầu mỗi tháng miễn phí. Định danh đăng nhập và thuộc tính bắt buộc không đổi được sau khi tạo.
- App client cho SPA và mobile không có client secret, đăng nhập bằng authorization code + PKCE qua trang managed login.
- ID token cho frontend biết người dùng là ai; access token gửi cho API; refresh token lấy token mới. Access và ID token sống 5 phút tới 1 ngày, refresh token 60 phút tới 10 năm.
- API kiểm năm điều: chữ ký theo JWKS, `iss`, `token_use`, `client_id`, `exp`. Dùng `sub` làm id người dùng.
- Kiểm JWT tại chỗ không biết token đã bị thu hồi: giữ access token ngắn.
- `update-user-pool` đặt mọi trường không đưa vào về mặc định; user pool có deletion protection và domain phải gỡ hai thứ đó trước khi xoá.
- Identity pool dùng ID token, cấp credentials theo role; trust policy phải kiểm `aud` và `amr`.

#### Góc ôn thi SAA

| Đề nói | Nghĩ ngay tới |
|---|---|
| Thêm đăng ký, đăng nhập cho web hoặc mobile app, không muốn tự quản lý mật khẩu | Cognito user pool |
| App mobile cần upload thẳng lên S3 hoặc ghi DynamoDB, không nhúng access key | Cognito identity pool, credentials tạm thời qua IAM role |
| Người dùng đăng nhập bằng Google, Facebook, Apple | User pool với social identity provider (hoặc identity pool nhận token của nhà cung cấp đó) |
| Nhân viên đăng nhập bằng tài khoản công ty (AD, SAML) | User pool liên kết SAML, hoặc IAM Identity Center nếu là truy cập AWS console |
| Khách chưa đăng nhập được dùng một phần chức năng có gọi AWS | Identity pool bật unauthenticated identities, role riêng cho khách |
| ALB tự bắt đăng nhập trước khi vào app, không sửa code app | Listener HTTPS với action `authenticate-cognito` |
| API Gateway chỉ cho request có token hợp lệ | Cognito user pool authorizer (REST API) hoặc JWT authorizer (HTTP API) |
| Mỗi người dùng chỉ đọc được thư mục S3 của mình | Identity pool + policy dùng `${cognito-identity.amazonaws.com:sub}` |
| Bắt MFA, phát hiện đăng nhập bất thường | MFA của user pool; threat protection (plan Plus) |
| Custom domain cho trang đăng nhập | Chứng chỉ ACM ở `us-east-1` |

#### Câu hỏi ôn tập

**Câu 1.** Một app mobile cho người dùng đăng nhập bằng Facebook rồi tải ảnh lên S3. Cách nào an toàn nhất?

A. Nhúng access key của một IAM user chỉ có quyền `s3:PutObject` vào app.
B. Dùng Cognito identity pool đổi token Facebook lấy credentials tạm thời của một IAM role chỉ được ghi vào thư mục của người đó.
C. Tạo một bucket public để app ghi vào.
D. Tạo một IAM user cho mỗi người dùng app.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Identity pool cấp credentials tạm thời theo role, có thể giới hạn theo `${cognito-identity.amazonaws.com:sub}` (mục 7). A lộ key cố định trong app. C ai cũng ghi được. D không mở rộng được và IAM có giới hạn số user.
</details>

**Câu 2.** API nhận được một JWT do Cognito phát. Bước kiểm tra nào chặn được việc người dùng tự sửa `sub` trong token thành id của người khác?

A. Kiểm `exp`.
B. Kiểm chữ ký bằng JWKS của user pool.
C. Kiểm `token_use`.
D. Giải mã base64 payload.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Sửa payload làm chữ ký không còn khớp, và không ai ký lại được nếu không có khoá bí mật của Cognito (mục 5.2, kiểm tra 8 ở mục 9). A, C chỉ đọc claim mà kẻ tấn công đã tự sửa. D chỉ đọc nội dung, không kiểm gì.
</details>

**Câu 3.** Một công ty muốn ALB chỉ cho người đã đăng nhập vào ứng dụng web nội bộ, không sửa code ứng dụng. Làm gì?

A. Thêm security group chỉ cho IP văn phòng.
B. Dùng action `authenticate-cognito` trên listener HTTPS của ALB.
C. Bật AWS WAF.
D. Dùng Cognito identity pool.

<details markdown="1">
<summary>Đáp án</summary>

**B.** ALB tự xử lý đăng nhập với Cognito và chuyển claim cho app qua header (mục 8). A giới hạn theo mạng, không theo người dùng. C lọc request độc hại, không xác thực người dùng. D cấp credentials AWS, không bảo vệ ALB.
</details>

**Câu 4.** Người dùng đã bấm đăng xuất trên mọi thiết bị (`GlobalSignOut`), nhưng một API tự kiểm JWT vẫn chấp nhận access token cũ thêm một lúc. Vì sao, và giảm thời gian đó thế nào?

A. Cognito bị lỗi; mở ticket cho AWS Support.
B. API kiểm token tại chỗ nên không biết token bị thu hồi; giảm thời hạn access token.
C. Refresh token vẫn còn hiệu lực; tắt refresh token.
D. JWKS đã đổi khoá; tải lại JWKS.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Kiểm JWT bằng chữ ký không hỏi Cognito, nên token còn hợp lệ với API tới `exp` (mục 5.5). Access token 5–15 phút thu hẹp khoảng đó. C sai vì GlobalSignOut đã thu hồi refresh token (mục 4.5). A, D không liên quan.
</details>

**Câu 5.** Trong Cognito, phát biểu nào đúng?

A. ID token dùng để gọi API, access token chỉ để hiển thị thông tin người dùng.
B. Có thể đổi định danh đăng nhập từ username sang email sau khi tạo user pool.
C. App client cho single-page app nên có client secret để tăng bảo mật.
D. Identity pool đổi ID token lấy credentials AWS tạm thời; user pool phát JWT sau khi đăng nhập.

<details markdown="1">
<summary>Đáp án</summary>

**D.** Đúng như mục 1 và mục 7. A ngược: access token gửi cho API, ID token cho frontend. B không đổi được, console cảnh báo ngay lúc tạo (mục 2). C sai vì secret gửi xuống trình duyệt thì ai cũng đọc được; SPA dùng PKCE thay cho secret.
</details>

Bài tiếp theo đặt thêm các lớp bảo vệ quanh todo app: **AWS WAF** trước CloudFront để chặn request độc hại và giới hạn tốc độ, **CloudTrail** ghi lại mọi thao tác trên account, cùng một vòng qua GuardDuty, Inspector, Macie, Config và Security Hub, mỗi dịch vụ trả lời một câu hỏi khác nhau về an ninh.
