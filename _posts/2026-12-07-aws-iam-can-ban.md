---
layout: post
title:  "359. AWS cho backend developer (Bài 4: IAM căn bản, user, group và cách đọc policy)."
date:   2026-12-07 09:30:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, IAM, Security]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 4
---
[Bài trước]({{ site.baseurl }}/aws-cli-sdk/) chạy script backup bằng quyền Administrator. Tiện cho lúc học, nhưng không ai cho một script backup quyền xoá cả tài khoản. Bài này học **IAM** (Identity and Access Management): ai được làm gì, trên tài nguyên nào. Đây là chủ đề nặng nhất của mọi đề thi AWS (domain bảo mật chiếm 26–30%), và cũng là nguồn của phần lớn lỗi <mark>AccessDenied</mark> bạn sẽ gặp khi đi làm.

> **Trong bài này**
> - Bạn sẽ làm được: đọc và viết một policy JSON, hiểu vì sao một request bị từ chối, viết policy tối thiểu cho script backup, tạo user và group bằng CLI rồi kiểm tra quyền bằng policy simulator.
> - Lab: 30 phút. Chi phí: 0 (IAM miễn phí).
> - Đề thi: CLF-C02 D2 (IAM, least privilege), SAA-C03 D1 (policy, quyền truy cập), DVA-C03 D2 (policy cho ứng dụng).

#### Hai câu hỏi IAM trả lời

Mỗi request tới AWS phải qua hai bước:

1. **Xác thực (authentication)**: bạn là ai? Request được ký bằng credential của một **principal**: root, IAM user, hoặc một role đang được assume.
2. **Phân quyền (authorization)**: principal đó có được làm **hành động** này trên **tài nguyên** này không? IAM trả lời bằng cách đọc các **policy** liên quan.

Vài điều cần nhớ về IAM nói chung:

- IAM là service **global**: user, group, role, policy không thuộc Region nào.
- IAM **miễn phí**.
- Mọi thứ mặc định là **bị từ chối**. Một user mới tạo, chưa gắn policy, không làm được gì cả.

#### Các loại danh tính

| Danh tính | Là gì | Dùng cho |
|---|---|---|
| **Root user** | Email đăng ký tài khoản, toàn quyền | Vài việc chỉ root làm được (bài 2) |
| **IAM user** | Một danh tính lâu dài trong tài khoản, có mật khẩu console và/hoặc access key | Hệ thống bên ngoài không dùng được role, tài khoản cũ. Với người, ưu tiên Identity Center |
| **IAM group** | Tập hợp user, gắn policy cho cả nhóm | Quản lý quyền theo vai trò: <mark>developers</mark>, <mark>readonly</mark> |
| **IAM role** | Danh tính không có mật khẩu hay key, ai được phép thì "đội" nó để lấy credential tạm | Service AWS (EC2, Lambda, ECS), truy cập chéo tài khoản, CI/CD, người dùng qua Identity Center. Bài 5 |

Hai điều về group hay ra đề: group **không lồng nhau** được (group không chứa group), và group **không phải principal**, nên không thể ghi tên group trong policy của một bucket S3 để cấp quyền.

#### Đọc một policy

Policy là tài liệu JSON. Đây là policy ta sẽ dùng trong lab, cho script backup của todo API:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "ListBackupsOnly",
      "Effect": "Allow",
      "Action": "s3:ListBucket",
      "Resource": "arn:aws:s3:::todo-backup-111122223333-ap-southeast-1",
      "Condition": {"StringLike": {"s3:prefix": "backups/*"}}
    },
    {
      "Sid": "ReadWriteBackups",
      "Effect": "Allow",
      "Action": ["s3:PutObject", "s3:GetObject"],
      "Resource": "arn:aws:s3:::todo-backup-111122223333-ap-southeast-1/backups/*"
    },
    {
      "Sid": "NeverDelete",
      "Effect": "Deny",
      "Action": "s3:DeleteObject",
      "Resource": "*"
    }
  ]
}
```

- **Version**: luôn là <mark>2012-10-17</mark>, phiên bản ngôn ngữ policy, không phải ngày bạn viết.
- **Statement**: danh sách các câu lệnh, mỗi câu có:
  - **Sid**: tên tuỳ ý, để đọc cho dễ.
  - **Effect**: <mark>Allow</mark> hoặc <mark>Deny</mark>.
  - **Action**: hành động, dạng <mark>service:TênAPI</mark>, cho phép ký tự đại diện như <mark>s3:Get*</mark>.
  - **Resource**: tài nguyên, viết bằng **ARN**.
  - **Condition** (tuỳ chọn): điều kiện thêm, ví dụ chỉ khi liệt kê với tiền tố <mark>backups/</mark>, chỉ từ một dải IP, chỉ khi có MFA.

**ARN** (Amazon Resource Name) là "địa chỉ" của tài nguyên: <mark>arn:aws:service:region:account-id:resource</mark>. Một số service bỏ trống vài phần: ARN của bucket S3 không có region và account (<mark>arn:aws:s3:::tên-bucket</mark>) vì tên bucket đã duy nhất toàn cầu, còn ARN của IAM không có region vì IAM là global.

Một chi tiết của S3 làm khổ rất nhiều người: <mark>s3:ListBucket</mark> là hành động trên **bucket** (<mark>arn:aws:s3:::bucket</mark>), còn <mark>s3:GetObject</mark>, <mark>s3:PutObject</mark> là hành động trên **object** (<mark>arn:aws:s3:::bucket/*</mark>). Viết <mark>ListBucket</mark> với ARN có <mark>/*</mark> thì không bao giờ khớp, và bạn nhận AccessDenied dù "đã cho quyền rồi".

#### Các loại policy

| Loại | Gắn vào | Có Principal? | Ví dụ |
|---|---|---|---|
| **Identity-based** | User, group, role | Không (principal chính là thứ được gắn) | Policy ở trên |
| **Resource-based** | Tài nguyên | Có, ghi rõ ai được truy cập | Bucket policy của S3, policy của SQS queue, key policy của KMS |
| **Permissions boundary** | User, role | Không | Giới hạn trần quyền tối đa, kể cả khi policy khác cho nhiều hơn |
| **SCP** (Service Control Policy) | Tài khoản hoặc nhóm tài khoản trong AWS Organizations | Không | "Không ai trong các tài khoản dev được dùng Region ngoài Singapore" |

Identity-based policy lại chia ba kiểu:

- **AWS managed**: AWS viết sẵn, như <mark>AdministratorAccess</mark>, <mark>ReadOnlyAccess</mark>, <mark>AmazonS3ReadOnlyAccess</mark>. Tiện, nhưng thường rộng hơn mức cần.
- **Customer managed**: bạn viết, dùng lại cho nhiều user, group, role, có phiên bản. Lựa chọn mặc định cho ứng dụng thật.
- **Inline**: nhúng thẳng vào một user, group hoặc role, sống chết cùng nó. Dùng khi quyền chỉ dành riêng cho đúng một danh tính.

SCP và permissions boundary **không cấp quyền**, chúng chỉ đặt giới hạn. Một hành động phải được cho phép bởi identity-based hoặc resource-based policy, **và** không bị SCP hay boundary chặn.

#### IAM quyết định thế nào

![Có Deny khớp thì từ chối; không có thì cần một Allow khớp; không có Allow thì từ chối mặc định]({{ site.baseurl }}/assets/images/post_359/danh-gia-policy.svg)

Gom tất cả policy áp dụng cho request lại, rồi:

1. Có **Deny** nào khớp không? Có thì **từ chối**, hết chuyện. Deny tường minh luôn thắng.
2. Có **Allow** nào khớp không? Có thì **cho phép**.
3. Không có gì khớp: **từ chối mặc định** (implicit deny).

Với truy cập chéo tài khoản (tài khoản A truy cập bucket của tài khoản B), cần cả hai phía đồng ý: identity-based policy bên A cho phép, **và** resource-based policy bên B cho phép.

#### Lab phần 1: tự chạy logic đánh giá trên máy

Trước khi đụng tới AWS, ta mô phỏng logic ở trên bằng vài chục dòng Python. Không cần tài khoản, mục đích là thấy tận mắt Allow, Deny tường minh và Deny mặc định khác nhau ra sao.

Tạo thư mục lab và file policy (thay <mark>111122223333</mark> bằng account ID của bạn nếu muốn, với phần mô phỏng thì giá trị nào cũng được):

```bash
mkdir -p ~/aws-lab/iam && cd ~/aws-lab/iam
ACCOUNT_ID=111122223333
BUCKET="todo-backup-$ACCOUNT_ID-ap-southeast-1"
cat > todo-backup-policy.json <<EOF
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "ListBackupsOnly",
      "Effect": "Allow",
      "Action": "s3:ListBucket",
      "Resource": "arn:aws:s3:::$BUCKET",
      "Condition": {"StringLike": {"s3:prefix": "backups/*"}}
    },
    {
      "Sid": "ReadWriteBackups",
      "Effect": "Allow",
      "Action": ["s3:PutObject", "s3:GetObject"],
      "Resource": "arn:aws:s3:::$BUCKET/backups/*"
    },
    {
      "Sid": "NeverDelete",
      "Effect": "Deny",
      "Action": "s3:DeleteObject",
      "Resource": "*"
    }
  ]
}
EOF
python3 -m json.tool todo-backup-policy.json > /dev/null && echo "JSON hợp lệ"
```

Lưu file <mark>iam_eval.py</mark>:

```python
#!/usr/bin/env python3
"""Mô phỏng (rút gọn) cách IAM đánh giá identity-based policy.

Chỉ để học: hỗ trợ Effect, Action, Resource có ký tự đại diện * và ?,
và Condition dạng StringEquals / StringLike. IAM thật còn nhiều thứ khác
(NotAction, resource policy, SCP, permissions boundary...).
"""
import json
import sys
from fnmatch import fnmatchcase


def as_list(v):
    return v if isinstance(v, list) else [v]


def matches(stmt, action, resource, context):
    # Tên action không phân biệt hoa thường, ARN của resource thì có.
    if not any(fnmatchcase(action.lower(), a.lower()) for a in as_list(stmt["Action"])):
        return False
    if not any(fnmatchcase(resource, r) for r in as_list(stmt["Resource"])):
        return False
    for op, conds in stmt.get("Condition", {}).items():
        for key, expected in conds.items():
            actual = context.get(key)
            if actual is None:
                return False
            if op == "StringEquals" and actual not in as_list(expected):
                return False
            if op == "StringLike" and not any(fnmatchcase(actual, e) for e in as_list(expected)):
                return False
    return True


def evaluate(policies, action, resource, context=None):
    context = context or {}
    stmts = [s for p in policies for s in as_list(p["Statement"])]
    hits = [s for s in stmts if matches(s, action, resource, context)]
    for s in hits:
        if s["Effect"] == "Deny":
            return "DENY (explicit)", s.get("Sid", "")
    for s in hits:
        if s["Effect"] == "Allow":
            return "ALLOW", s.get("Sid", "")
    return "DENY (mặc định)", ""


if __name__ == "__main__":
    policy = json.load(open(sys.argv[1]))
    bucket = sys.argv[2]
    tests = [
        ("s3:PutObject", f"arn:aws:s3:::{bucket}/backups/todos.json", {}),
        ("s3:GetObject", f"arn:aws:s3:::{bucket}/backups/todos.json", {}),
        ("s3:DeleteObject", f"arn:aws:s3:::{bucket}/backups/todos.json", {}),
        ("s3:PutObject", f"arn:aws:s3:::{bucket}/secret.txt", {}),
        ("s3:ListBucket", f"arn:aws:s3:::{bucket}", {"s3:prefix": "backups/"}),
        ("s3:ListBucket", f"arn:aws:s3:::{bucket}", {"s3:prefix": ""}),
        ("s3:DeleteBucket", f"arn:aws:s3:::{bucket}", {}),
    ]
    for action, resource, ctx in tests:
        decision, sid = evaluate([policy], action, resource, ctx)
        short = resource.split(":::")[1]
        extra = f" prefix={ctx['s3:prefix']!r}" if ctx else ""
        print(f"{decision:<16} {action:<16} {short}{extra}  {sid}")
```

Chạy:

```bash
python3 iam_eval.py todo-backup-policy.json $BUCKET
```

```
ALLOW            s3:PutObject     todo-backup-111122223333-ap-southeast-1/backups/todos.json  ReadWriteBackups
ALLOW            s3:GetObject     todo-backup-111122223333-ap-southeast-1/backups/todos.json  ReadWriteBackups
DENY (explicit)  s3:DeleteObject  todo-backup-111122223333-ap-southeast-1/backups/todos.json  NeverDelete
DENY (mặc định)  s3:PutObject     todo-backup-111122223333-ap-southeast-1/secret.txt  
ALLOW            s3:ListBucket    todo-backup-111122223333-ap-southeast-1 prefix='backups/'  ListBackupsOnly
DENY (mặc định)  s3:ListBucket    todo-backup-111122223333-ap-southeast-1 prefix=''  
DENY (mặc định)  s3:DeleteBucket  todo-backup-111122223333-ap-southeast-1
```

Đọc từng dòng:

- Ghi và đọc trong <mark>backups/</mark>: Allow khớp, không Deny nào khớp, **cho phép**.
- Xoá: dù sau này ai đó gắn thêm <mark>AdministratorAccess</mark> cho user, statement <mark>NeverDelete</mark> vẫn chặn. Deny tường minh thắng mọi Allow.
- Ghi ra ngoài <mark>backups/</mark>, liệt kê toàn bucket, xoá bucket: không có Allow nào khớp, **từ chối mặc định**. Đó là least privilege: chỉ cho đúng việc cần.

Thử sửa policy rồi chạy lại: đổi Resource của <mark>ListBackupsOnly</mark> thành <mark>arn:aws:s3:::$BUCKET/*</mark> để thấy <mark>ListBucket</mark> chuyển thành bị từ chối, đúng cái bẫy ARN bucket và object ở trên.

#### Lab phần 2: tạo policy, group và user trên AWS

Mở terminal đã đăng nhập ở bài 3 (<mark>export AWS_PROFILE=admin</mark>), đứng trong thư mục <mark>~/aws-lab/iam</mark>. Sinh lại file policy với account ID thật:

```bash
ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)
BUCKET="todo-backup-$ACCOUNT_ID-ap-southeast-1"
sed -i.bak "s/111122223333/$ACCOUNT_ID/g" todo-backup-policy.json
grep -c "$ACCOUNT_ID" todo-backup-policy.json
```

Kiểm tra cú pháp và các cảnh báo bảo mật bằng IAM Access Analyzer (miễn phí):

```bash
aws accessanalyzer validate-policy --policy-type IDENTITY_POLICY \
  --policy-document file://todo-backup-policy.json \
  --query "findings[].[findingType,issueCode]" --output table
```

Kết quả rỗng nghĩa là không có lỗi hay cảnh báo. Nếu viết sai tên action hoặc ARN, lệnh này chỉ ra dòng nào có vấn đề, nhanh hơn nhiều so với đợi AccessDenied lúc chạy.

Tạo customer managed policy, một group và một user, rồi gắn với nhau:

```bash
POLICY_ARN=$(aws iam create-policy --policy-name todo-backup-policy \
  --policy-document file://todo-backup-policy.json \
  --tags Key=Project,Value=aws-lab \
  --query Policy.Arn --output text)
echo $POLICY_ARN

aws iam create-group --group-name todo-backup-group
aws iam attach-group-policy --group-name todo-backup-group --policy-arn $POLICY_ARN

aws iam create-user --user-name todo-backup --tags Key=Project,Value=aws-lab
aws iam add-user-to-group --user-name todo-backup --group-name todo-backup-group
```

```
arn:aws:iam::111122223333:policy/todo-backup-policy
```

User này **không có mật khẩu và không có access key**: ta chỉ cần nó làm đối tượng để kiểm tra quyền. Kiểm tra quan hệ:

```bash
aws iam list-groups-for-user --user-name todo-backup --query "Groups[].GroupName" --output text
aws iam list-attached-group-policies --group-name todo-backup-group --output table
```

```
todo-backup-group
-------------------------------------------------------------------------
|                       ListAttachedGroupPolicies                       |
+-----------------------------------------------------------------------+
||                          AttachedPolicies                           ||
|+------------+--------------------------------------------------------+|
||  PolicyArn |  arn:aws:iam::111122223333:policy/todo-backup-policy   ||
||  PolicyName|  todo-backup-policy                                    ||
|+------------+--------------------------------------------------------+|
```

#### Lab phần 3: kiểm tra quyền bằng policy simulator

IAM có sẵn một bộ mô phỏng thật, chạy trên mọi policy đang gắn vào user (qua group, trực tiếp, inline):

```bash
aws iam simulate-principal-policy \
  --policy-source-arn arn:aws:iam::$ACCOUNT_ID:user/todo-backup \
  --action-names s3:PutObject s3:GetObject s3:DeleteObject \
  --resource-arns arn:aws:s3:::$BUCKET/backups/todos.json \
  --query "EvaluationResults[].[EvalActionName,EvalDecision]" --output table
```

Kết quả có ba giá trị quyết định của IAM, khớp với phần mô phỏng bằng Python:

```
---------------------------------------
|       SimulatePrincipalPolicy       |
+------------------+------------------+
|  s3:PutObject    |  allowed         |
|  s3:GetObject    |  allowed         |
|  s3:DeleteObject |  explicitDeny    |
+------------------+------------------+
```

Thử thêm với điều kiện <mark>s3:prefix</mark>:

```bash
aws iam simulate-principal-policy \
  --policy-source-arn arn:aws:iam::$ACCOUNT_ID:user/todo-backup \
  --action-names s3:ListBucket \
  --resource-arns arn:aws:s3:::$BUCKET \
  --context-entries "ContextKeyName=s3:prefix,ContextKeyValues=backups/,ContextKeyType=string" \
  --query "EvaluationResults[].[EvalActionName,EvalDecision]" --output text
```

Kết quả là <mark>allowed</mark>; đổi <mark>ContextKeyValues=backups/</mark> thành <mark>ContextKeyValues=private/</mark> sẽ ra <mark>implicitDeny</mark>. Trên console, cùng công cụ này nằm ở trang **IAM Policy Simulator**. Đây là cách debug AccessDenied nhanh nhất khi đi làm: hỏi IAM trực tiếp thay vì đoán.

#### Dọn tài nguyên

IAM bắt xoá theo thứ tự: không xoá được user còn trong group, group còn gắn policy, hay policy còn đang được gắn. Làm sai thứ tự sẽ gặp lỗi <mark>DeleteConflict</mark>.

```bash
aws iam remove-user-from-group --user-name todo-backup --group-name todo-backup-group
aws iam delete-user --user-name todo-backup
aws iam detach-group-policy --group-name todo-backup-group --policy-arn $POLICY_ARN
aws iam delete-group --group-name todo-backup-group
aws iam delete-policy --policy-arn $POLICY_ARN
aws iam list-policies --scope Local --query "Policies[].PolicyName" --output text
```

Lệnh cuối liệt kê customer managed policy còn lại; không còn <mark>todo-backup-policy</mark> là xong. IAM không tính tiền, nhưng user và policy thừa là rủi ro bảo mật, nên vẫn dọn. Giữ lại file <mark>todo-backup-policy.json</mark> cho bài 5.

#### Khi bắt buộc phải có IAM user

Vẫn có lúc cần IAM user với access key, ví dụ một hệ thống bên ngoài AWS không hỗ trợ OIDC hay role. Khi đó:

- Chỉ cấp quyền tối thiểu, gắn qua group.
- Mỗi user tối đa 2 access key, đủ để **xoay vòng**: tạo key mới, cập nhật hệ thống, vô hiệu hoá key cũ, chờ xem có gì hỏng không, rồi xoá.
- Dùng **credential report** (danh sách mọi user, tuổi mật khẩu và key, lần dùng cuối) và **last accessed** (service nào user chưa từng dùng) để tìm quyền và key thừa.
- Đặt **password policy** cho tài khoản (độ dài, độ phức tạp, hết hạn) và bắt MFA cho user có mật khẩu console.

#### Lỗi hay gặp

- **ARN bucket và object lẫn lộn** trong policy S3 như đã nói.
- **Tưởng thêm Allow là được** trong khi có một Deny ở đâu đó (SCP, permissions boundary, bucket policy). Deny luôn thắng.
- **Quên Condition không khớp**: policy có điều kiện <mark>aws:MultiFactorAuthPresent</mark> hay dải IP, request từ CLI không thoả là bị từ chối.
- **Gắn <mark>AdministratorAccess</mark> "cho chạy trước rồi tính"**: quyền rộng tạm thời thường thành vĩnh viễn. Bắt đầu hẹp, AccessDenied báo rõ thiếu action nào, thêm dần.
- **Thay đổi IAM có độ trễ ngắn**: vừa sửa policy mà vẫn AccessDenied, đợi vài giây rồi thử lại trước khi kết luận sai.

#### Góc ôn thi

| Đề hỏi | Đáp án thường là |
|---|---|
| "Grant only the permissions required" | Least privilege, customer managed policy hẹp |
| Gán cùng quyền cho nhiều developer | IAM group |
| Quyền cho ứng dụng hoặc service AWS | IAM role, không phải user |
| Ngăn mọi tài khoản trong tổ chức dùng một service hoặc Region | SCP trong AWS Organizations |
| Cho developer tự tạo role nhưng không vượt quá một mức quyền | Permissions boundary |
| Cho tài khoản khác truy cập bucket | Bucket policy (resource-based) có Principal là tài khoản kia, cộng quyền phía tài khoản kia |
| Tìm tài nguyên đang chia sẻ ra ngoài tài khoản, kiểm tra policy | IAM Access Analyzer |
| Liệt kê user và trạng thái mật khẩu, access key | Credential report |
| Allow và Deny cùng khớp | Deny thắng |

#### Câu hỏi ôn tập

**1.** Một user thuộc group có policy <mark>AmazonS3FullAccess</mark>. User đó còn được gắn trực tiếp một inline policy Deny <mark>s3:DeleteBucket</mark> trên mọi tài nguyên. User gọi DeleteBucket. Kết quả?

- A. Thành công, vì policy của group cho phép toàn quyền S3
- B. Bị từ chối, vì Deny tường minh thắng Allow
- C. Thành công, vì policy gắn trực tiếp được ưu tiên hơn policy của group
- D. Phụ thuộc thứ tự gắn policy

<details markdown="1">
<summary>Đáp án</summary>

**B.** IAM gom mọi policy lại; có Deny khớp là từ chối, không quan tâm policy nằm ở đâu hay gắn lúc nào.
</details>

**2.** Policy dưới đây được gắn cho một user. User chạy <mark>aws s3 ls s3://reports-bucket</mark> và bị AccessDenied. Vì sao?

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Action": ["s3:ListBucket", "s3:GetObject"],
    "Resource": "arn:aws:s3:::reports-bucket/*"
  }]
}
```

- A. Thiếu quyền <mark>s3:ListAllMyBuckets</mark>
- B. <mark>s3:ListBucket</mark> cần Resource là ARN của bucket <mark>arn:aws:s3:::reports-bucket</mark>, không phải <mark>/*</mark>
- C. Phải dùng <mark>"Action": "s3:*"</mark>
- D. Cần thêm bucket policy

<details markdown="1">
<summary>Đáp án</summary>

**B.** ListBucket là hành động trên bucket. Thêm một statement với Resource <mark>arn:aws:s3:::reports-bucket</mark> là chạy. A chỉ cần cho <mark>aws s3 ls</mark> không tham số (liệt kê mọi bucket).
</details>

**3.** Công ty dùng AWS Organizations và muốn bảo đảm không ai trong các tài khoản thuộc OU "Dev" tạo được tài nguyên ngoài Region ap-southeast-1, kể cả admin của các tài khoản đó. Dùng gì?

- A. IAM policy gắn cho từng user
- B. Service Control Policy gắn vào OU Dev
- C. Permissions boundary
- D. Bucket policy

<details markdown="1">
<summary>Đáp án</summary>

**B.** SCP áp dụng cho mọi principal trong tài khoản (trừ một số ngoại lệ của AWS), admin trong tài khoản không gỡ được. A và C phải gắn từng danh tính và admin có thể tự sửa.
</details>

**4.** Một team lead muốn developer tự tạo role cho Lambda của họ, nhưng role đó không bao giờ được có quyền vượt quá đọc ghi DynamoDB và ghi log. Cách nào phù hợp?

- A. Cho developer quyền <mark>iam:*</mark>
- B. Yêu cầu mọi role mà developer tạo phải gắn một permissions boundary giới hạn ở DynamoDB và CloudWatch Logs
- C. Dùng SCP chặn IAM
- D. Tạo sẵn mọi role cho developer

<details markdown="1">
<summary>Đáp án</summary>

**B.** Đây đúng là việc permissions boundary sinh ra để làm: uỷ quyền tạo role nhưng đặt trần quyền. C chặn luôn việc tạo role; D không sai nhưng không phải điều đề hỏi.
</details>

**5.** Một đồng nghiệp đề xuất dùng IAM group làm Principal trong bucket policy để cấp quyền cho cả nhóm. Nhận xét nào đúng?

- A. Được, group là một principal hợp lệ
- B. Không được, group không phải principal; gắn policy cho group, hoặc ghi user/role cụ thể trong bucket policy
- C. Được, nhưng chỉ trong cùng Region
- D. Được, nếu group có ít hơn 10 user

<details markdown="1">
<summary>Đáp án</summary>

**B.** Group chỉ là cách gom user để gắn identity-based policy, không thể được nhắc tới làm Principal.
</details>

#### Tóm tắt

- IAM trả lời ai được làm gì trên tài nguyên nào; global, miễn phí, mặc định từ chối.
- Policy gồm Effect, Action, Resource, Condition; tài nguyên viết bằng ARN. Cẩn thận ARN bucket và object của S3.
- Đánh giá: Deny tường minh thắng tất cả, rồi cần ít nhất một Allow, không có thì từ chối mặc định.
- Identity-based, resource-based cấp quyền; SCP và permissions boundary chỉ đặt giới hạn.
- Kiểm tra policy bằng Access Analyzer (cú pháp) và policy simulator (kết quả), xoá IAM theo đúng thứ tự.
- Bài tiếp theo: IAM role, cách để script backup, EC2, Lambda có quyền mà không cần access key.
