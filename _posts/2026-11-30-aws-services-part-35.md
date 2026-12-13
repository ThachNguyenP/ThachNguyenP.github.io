---
layout: post
title:  "258. AWS cho backend developer (Bài 35: KMS: customer managed key, key policy, envelope encryption, grant và rotation)."
date:   2026-11-30 13:40:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, KMS, IAM, Parameter Store, CloudTrail, Terraform]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 35
---
Từ đầu series, nhiều thứ đã được mã hoá mà ta gần như không phải làm gì: object trong S3, ổ EBS, bảng DynamoDB, mật khẩu RDS trong Secrets Manager, SecureString trong Parameter Store ở Bài 34. Đằng sau tất cả là **AWS Key Management Service (KMS)**, dịch vụ giữ các key mã hoá và thực hiện thao tác mã hoá, giải mã thay cho bạn. Key không bao giờ rời khỏi KMS: bạn gửi dữ liệu (hoặc một data key) lên, KMS trả về kết quả, và mọi lần dùng key đều phải qua kiểm tra quyền và được ghi vào CloudTrail.

Bài 34 dùng key do AWS quản lý `aws/ssm`, loại key mà mọi người trong account đều dùng được nếu có quyền đọc parameter. Bài này tạo một **customer managed key** cho riêng todo API. Ta đọc key policy, mã hoá và giải mã trực tiếp, thử encryption context, dùng envelope encryption cho file lớn hơn giới hạn 4 KB. Sau đó ta mã hoá token webhook của app bằng key đó, xem app hỏng ra sao khi thiếu quyền, cấp quyền chỉ qua Parameter Store, thử grant, rồi đi hết vòng đời của key: rotation, disable, đặt lịch xoá và huỷ lịch xoá.

> **Trong bài này**
> - **Bạn sẽ làm được:** phân biệt AWS owned key, AWS managed key và customer managed key; tạo key bằng Terraform với key policy; dùng Encrypt, Decrypt, encryption context; viết envelope encryption bằng GenerateDataKey; hiểu vì sao key policy là kiểm soát chính; cấp quyền giải mã chỉ qua một dịch vụ bằng `kms:ViaService`; dùng grant; bật rotation và xoay ngay; disable key, đặt lịch xoá, huỷ lịch xoá; đọc encryption context trong CloudTrail.
> - **Thời gian:** khoảng 1,5 giờ.
> - **Chi phí:** customer managed key 1 USD mỗi tháng, tính theo giờ; mỗi lần rotation (lần thứ nhất và thứ hai) cộng thêm 1 USD mỗi tháng, từ lần thứ ba không cộng nữa. Key đang chờ xoá không tính tiền. Request đối xứng 0,03 USD mỗi 10.000 lần, 20.000 request đầu mỗi tháng miễn phí. Interface endpoint cho KMS ở hai AZ khoảng 0,026 USD mỗi giờ. Phần lab tốn vài cent.
> - **Cần có:** mọi thứ từ Bài 34 (bảng `todos`, `infra/network` có endpoint SSM, `infra/config`, `infra/asg`, `infra/web`).
> - **Đề thi SAA-C03:** thuộc D1 (bảo mật). Đề hay hỏi: chọn loại key, key policy và IAM, envelope encryption, giới hạn 4 KB, rotation, xoá key, encryption context, Multi-Region key.

> **Thuật ngữ trong bài**
> - **KMS key**: key mã hoá nằm trong KMS. Phần bí mật bên trong gọi là **key material**, không bao giờ rời KMS ở dạng rõ.
> - **Customer managed key**: key do bạn tạo, bạn viết key policy, bạn bật rotation, disable, xoá.
> - **AWS managed key**: key một dịch vụ AWS tạo trong account của bạn, alias dạng `aws/<dịch vụ>`. Bạn xem được nhưng không sửa được.
> - **Key policy**: resource policy gắn vào key, quyết định ai được làm gì với key.
> - **Data key**: key mã hoá dùng ở phía bạn, do KMS sinh ra, được mã hoá bởi KMS key để lưu cạnh dữ liệu.
> - **Envelope encryption**: mã hoá dữ liệu bằng data key, rồi mã hoá data key bằng KMS key.
> - **Encryption context**: cặp khoá và giá trị không bí mật, gắn vào lúc mã hoá, phải đưa lại đúng khi giải mã.
> - **Grant**: quyền tạm thời trên một key, cấp cho một principal cho vài thao tác cụ thể.

#### 1. Ba loại key

KMS có ba loại key, khác nhau ở chỗ ai tạo, ai kiểm soát và ai trả tiền:

| | AWS owned key | AWS managed key | Customer managed key |
|---|---|---|---|
| Ai tạo | Dịch vụ AWS, nằm trong account của dịch vụ | Dịch vụ AWS, nằm trong account của bạn | Bạn |
| Thấy trong account | Không | Có, alias `aws/<dịch vụ>` | Có |
| Sửa key policy | Không | Không (chỉ xem) | Có |
| Rotation | Do dịch vụ quyết định | Tự động mỗi năm | Tuỳ chọn: tự động theo chu kỳ bạn đặt, hoặc xoay ngay |
| Disable, xoá | Không | Không | Có |
| Thấy lần dùng trong CloudTrail | Không | Có | Có |
| Phí theo tháng | Không | Không (vẫn tính phí request) | 1 USD mỗi key |

Khi tạo bucket S3 hay bảng DynamoDB mà không chọn gì, dữ liệu thường được mã hoá bằng AWS owned key: bạn không phải làm gì, nhưng cũng không kiểm soát được gì. AWS managed key là mức giữa: dịch vụ tạo key trong account của bạn ở lần đầu bạn chọn nó. Danh sách alias trong account lab cho thấy những dịch vụ đã dùng qua trong series:

```
$ aws kms list-aliases --query "Aliases[?starts_with(AliasName,'alias/aws/') || AliasName=='alias/todo-config'].[AliasName,TargetKeyId]" --output text
alias/aws/acm	4af34be4-570f-4b08-af39-8ae14fa49381
alias/aws/dax	96633259-43cf-465c-b4df-a0a611f26808
alias/aws/dynamodb	None
alias/aws/ebs	d54a7cc1-92a2-4d11-9f92-e2c5fb57c58e
alias/aws/elasticfilesystem	34e663c4-6eec-49ec-a866-efdbb9f0806b
alias/aws/es	None
alias/aws/glue	None
alias/aws/kinesisvideo	None
alias/aws/lambda	33fb6813-de35-4675-96b9-fb3827bc0816
alias/aws/rds	537612f4-b25c-477d-964e-ed15f9fc70b2
alias/aws/redshift	None
alias/aws/s3	10c12137-f88f-4200-9c69-f18690d73088
alias/aws/secretsmanager	6b33be34-8dac-4b8e-ae86-e5253048be01
alias/aws/ssm	52b82dc3-1533-410f-b802-9ea50811c1d9
alias/aws/xray	None
alias/todo-config	1aef118b-8bdd-48e8-87ff-b8fe71af3a1f
```

Alias có `TargetKeyId` là `None` được AWS đặt sẵn, key chỉ thật sự được tạo khi dịch vụ đó cần tới lần đầu. Dòng cuối là key ta tạo trong bài này.

Key policy của `aws/ssm` giải thích vì sao ở Bài 34, ai đọc được parameter thì cũng giải mã được SecureString. `get-key-policy` không nhận alias, phải dùng key ID:

```
$ aws kms get-key-policy --key-id alias/aws/ssm --policy-name default --output text

aws: [ERROR]: An error occurred (InvalidArnException) when calling the GetKeyPolicy operation: Key Aliases are not supported for this operation.

$ aws kms get-key-policy --key-id 52b82dc3-1533-410f-b802-9ea50811c1d9 --query Policy --output text
{
  "Version" : "2012-10-17",
  "Id" : "auto-ssm-1",
  "Statement" : [ {
    "Sid" : "Allow access through SSM for all principals in the account that are authorized to use SSM",
    "Effect" : "Allow",
    "Principal" : {
      "AWS" : "*"
    },
    "Action" : [ "kms:Encrypt", "kms:Decrypt", "kms:ReEncrypt*", "kms:GenerateDataKey*", "kms:DescribeKey" ],
    "Resource" : "*",
    "Condition" : {
      "StringEquals" : {
        "kms:CallerAccount" : "111122223333",
        "kms:ViaService" : "ssm.ap-southeast-1.amazonaws.com"
      }
    }
  }, {
    "Sid" : "Allow direct access to key metadata to the account",
    "Effect" : "Allow",
    "Principal" : {
      "AWS" : "arn:aws:iam::111122223333:root"
    },
    "Action" : [ "kms:Describe*", "kms:Get*", "kms:List*" ],
    "Resource" : "*"
  } ]
}
```

Statement đầu cho **mọi principal** (`"AWS": "*"`) trong account (`kms:CallerAccount`) dùng key, miễn là request đi qua Parameter Store (`kms:ViaService`). Không có cách nào thu hẹp lại, vì bạn không sửa được policy này. Muốn "đọc được parameter nhưng không giải mã được", hoặc muốn chỉ máy app prod giải mã được token của prod, cần một customer managed key.

#### 2. Tạo customer managed key

##### 2.1. Form tạo key trên console

Trang **Key Management Service**, mục **Customer managed keys**, bấm **Create key**. Bước đầu chọn loại key và mục đích dùng:

![Bước Configure key: Key type Symmetric hoặc Asymmetric, Key usage Encrypt and decrypt hoặc Generate and verify MAC](/assets/images/post_258/console-05-create-type.jpg)

Mở **Advanced options** sẽ thấy nguồn của key material và phạm vi region:

![Advanced options: Key material origin KMS, External, CloudHSM key store, External key store; Regionality Single-Region hoặc Multi-Region](/assets/images/post_258/console-06-create-advanced.jpg)

Các bước sau là gắn alias và tag, chọn **key administrators** (ai quản lý key), chọn **key users** (ai dùng key để mã hoá, giải mã), xem lại key policy rồi tạo.

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| Key type | Symmetric: một key vừa mã hoá vừa giải mã, không bao giờ rời KMS. Asymmetric: cặp public và private key | Symmetric | Asymmetric khi cần ký số, hoặc bên ngoài AWS cần mã hoá bằng public key |
| Key usage | Encrypt and decrypt, hoặc Generate and verify MAC (HMAC) | Encrypt and decrypt | HMAC khi cần tạo và kiểm tra mã xác thực, ví dụ ký token |
| Key material origin | KMS tự sinh (mặc định), bạn import key material của mình, hoặc key nằm trong CloudHSM hay key store bên ngoài | KMS | Yêu cầu tuân thủ bắt phải tự sinh key, hoặc phải dùng HSM riêng (CloudHSM) |
| Regionality | Single-Region, hoặc Multi-Region (chép được sang region khác, cùng key ID) | Single-Region | Dữ liệu mã hoá cần giải mã ở nhiều region (mục 7) |
| Alias | Tên dễ nhớ trỏ tới key | `todo-config` | |
| Key administrators | Principal được quản lý key (sửa policy, disable, đặt lịch xoá) nhưng không mã hoá, giải mã | Không chọn, dùng IAM (mục 2.2) | Khi tách người quản trị key khỏi người dùng key |
| Key users | Principal được mã hoá, giải mã | Không chọn, dùng IAM | Khi muốn cấp quyền ngay trong key policy |
| Rotation | Tự động tạo key material mới theo chu kỳ | Bật, 365 ngày | Rút ngắn chu kỳ (tối thiểu 90 ngày) nếu quy định yêu cầu |

Tôi không tạo key trên console mà bấm **Cancel**, rồi tạo bằng Terraform.

##### 2.2. Stack infra/kms

Stack mới `infra/kms`, `providers.tf` và `versions.tf` chép từ `infra/config`:

```hcl
# Bài 35: customer managed key cho các giá trị bí mật trong cấu hình của todo API.
data "aws_caller_identity" "me" {}

# Key policy tối thiểu, giống key policy mặc định khi tạo key bằng API:
# cho account toàn quyền, nghĩa là IAM policy trong account được dùng để cấp quyền trên key.
# Không có statement này thì IAM policy không có tác dụng với key.
data "aws_iam_policy_document" "key" {
  statement {
    sid = "EnableIAMPolicies"
    principals {
      type        = "AWS"
      identifiers = ["arn:aws:iam::${data.aws_caller_identity.me.account_id}:root"]
    }
    actions   = ["kms:*"]
    resources = ["*"]
  }
}

resource "aws_kms_key" "config" {
  description             = "todo API: mã hoá cấu hình bí mật trong Parameter Store"
  enable_key_rotation     = true
  rotation_period_in_days = 365
  deletion_window_in_days = 7 # terraform destroy chỉ đặt lịch xoá, sau 7 ngày key mới mất
  policy                  = data.aws_iam_policy_document.key.json
}

# Alias là tên dễ nhớ trỏ tới key; code và lệnh CLI dùng alias thay cho key ID.
resource "aws_kms_alias" "config" {
  name          = "alias/todo-config"
  target_key_id = aws_kms_key.config.key_id
}
```

Statement `EnableIAMPolicies` dễ bị hiểu nhầm là "cho root user toàn quyền". Thực ra principal `arn:aws:iam::<account>:root` nghĩa là **cả account**: nó cho phép IAM policy trong account quyết định ai dùng key. Đây là key policy mặc định khi tạo key bằng API; console thêm các statement cho key administrators và key users đã chọn. Mục 5.1 cho thấy điều gì xảy ra khi thiếu statement này.

Plan có hai tài nguyên: key và alias. Apply:

```
aws_kms_key.config: Creation complete after 13s [id=1aef118b-8bdd-48e8-87ff-b8fe71af3a1f]
aws_kms_alias.config: Creation complete after 0s [id=alias/todo-config]

Apply complete! Resources: 2 added, 0 changed, 0 destroyed.

Outputs:

alias = "alias/todo-config"
key_arn = "arn:aws:kms:ap-southeast-1:111122223333:key/1aef118b-8bdd-48e8-87ff-b8fe71af3a1f"

$ aws kms describe-key --key-id alias/todo-config --query "KeyMetadata.{KeyId:KeyId,KeyManager:KeyManager,KeySpec:KeySpec,KeyUsage:KeyUsage,KeyState:KeyState,Origin:Origin,MultiRegion:MultiRegion}"
{
    "KeyId": "1aef118b-8bdd-48e8-87ff-b8fe71af3a1f",
    "KeyManager": "CUSTOMER",
    "KeySpec": "SYMMETRIC_DEFAULT",
    "KeyUsage": "ENCRYPT_DECRYPT",
    "KeyState": "Enabled",
    "Origin": "AWS_KMS",
    "MultiRegion": false
}
```

`KeyManager: CUSTOMER` là customer managed key; `aws/ssm` có `KeyManager: AWS`. Trên console, key nằm trong danh sách **Customer managed keys** (key thứ hai, đang chờ xoá, là key thử ở mục 5.1):

![Danh sách Customer managed keys: todo-config Enabled và một key Pending deletion](/assets/images/post_258/console-04-key-list.jpg)

Trang chi tiết của key, phần **General configuration**:

![General configuration của key: alias todo-config, ARN, key material ID, trạng thái Enabled, Single Region](/assets/images/post_258/console-01-key.jpg)

Tab **Key policy** hiện đúng policy Terraform đã đặt:

![Tab Key policy: một statement EnableIAMPolicies cho principal root của account](/assets/images/post_258/console-02-key-policy.jpg)

#### 3. Encrypt và Decrypt

##### 3.1. Mã hoá trực tiếp và giới hạn 4 KB

Cách đơn giản nhất là gửi dữ liệu lên KMS. CLI nhận dữ liệu nhị phân qua `fileb://` và trả ciphertext dạng base64:

```
$ aws kms encrypt --key-id alias/todo-config --plaintext fileb://hello.txt --query "{KeyId:KeyId,Algorithm:EncryptionAlgorithm,CiphertextBlob:CiphertextBlob}"
{
    "KeyId": "arn:aws:kms:ap-southeast-1:111122223333:key/1aef118b-8bdd-48e8-87ff-b8fe71af3a1f",
    "Algorithm": "SYMMETRIC_DEFAULT",
    "CiphertextBlob": "AQICAHgljhFmjYRG0LIwUSFgwNj79bwHERvS8LEtexfPel9HjQHM/aHyoUkisl7siJIc6i5vAAAAazBpBgkqhkiG9w0BBwagXDBaAgEAMFUGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMrt7l5U+ZL4LMCXmQAgEQgCgl8GXyiiMW672uNJ7n/X7kJ+Sw4NgLFj9+FiGniQx37SRJ/SnYnqr8"
}

$ ls -l hello.txt hello.enc
165 hello.enc
13 hello.txt
```

`hello.txt` chứa "xin chào KMS", 13 byte. Ciphertext (đã giải base64 vào `hello.enc`) dài 165 byte: ngoài dữ liệu đã mã hoá, nó chứa thông tin để KMS biết key nào và key material nào đã dùng. Vì thế lệnh giải mã không cần chỉ định key:

```
$ aws kms decrypt --ciphertext-blob fileb://hello.enc --query "{KeyId:KeyId,Plaintext:Plaintext}"
{
    "KeyId": "arn:aws:kms:ap-southeast-1:111122223333:key/1aef118b-8bdd-48e8-87ff-b8fe71af3a1f",
    "Plaintext": "eGluIGNow6BvIEtNUw=="
}

$ aws kms decrypt --ciphertext-blob fileb://hello.enc --query Plaintext --output text | base64 -d
xin chào KMS
```

`Encrypt` chỉ nhận tối đa 4.096 byte:

```
$ aws kms encrypt --key-id alias/todo-config --plaintext fileb://p4096.bin --query KeyId
"arn:aws:kms:ap-southeast-1:111122223333:key/1aef118b-8bdd-48e8-87ff-b8fe71af3a1f"

$ aws kms encrypt --key-id alias/todo-config --plaintext fileb://p4097.bin --query KeyId

aws: [ERROR]: An error occurred (ValidationException) when calling the Encrypt operation: 1 validation error detected: Value at 'plaintext' failed to satisfy constraint: Member must have length less than or equal to 4096
```

4 KB đủ cho mật khẩu, token, khoá API, nhưng không đủ cho file. Hơn nữa, gửi mọi dữ liệu qua mạng tới KMS vừa chậm vừa tốn tiền theo request. Dữ liệu lớn dùng envelope encryption (mục 4).

##### 3.2. Encryption context

Lúc mã hoá có thể gắn thêm **encryption context**, các cặp khoá và giá trị mô tả dữ liệu, ví dụ "của người dùng u01, là ghi chú todo". Context không bị mã hoá và không bí mật, nhưng được ràng buộc với ciphertext: giải mã phải đưa lại đúng context đó.

```
$ aws kms encrypt --key-id alias/todo-config --plaintext fileb://hello.txt --encryption-context owner=u01,purpose=todo-note --query CiphertextBlob --output text | base64 -d > note.enc

$ aws kms decrypt --ciphertext-blob fileb://note.enc --query Plaintext --output text

aws: [ERROR]: An error occurred (InvalidCiphertextException) when calling the Decrypt operation:

$ aws kms decrypt --ciphertext-blob fileb://note.enc --encryption-context owner=u02,purpose=todo-note --query Plaintext --output text

aws: [ERROR]: An error occurred (InvalidCiphertextException) when calling the Decrypt operation:

$ aws kms decrypt --ciphertext-blob fileb://note.enc --encryption-context owner=u01,purpose=todo-note --query Plaintext --output text | base64 -d
xin chào KMS
```

Thiếu context hay sai context đều nhận cùng một lỗi `InvalidCiphertextException`, không có gợi ý gì thêm. Context có ba công dụng:

- **Chống tráo dữ liệu**: ai đó chép ciphertext ghi chú của u01 sang bản ghi của u02 thì app (giải mã với `owner=u02`) sẽ thất bại.
- **Phân quyền**: IAM policy và key policy có điều kiện `kms:EncryptionContext:<khoá>`, ví dụ chỉ cho giải mã khi `owner` khớp. Mục 5.3 dùng điều này.
- **Audit**: context hiện rõ trong CloudTrail (mục 5.6), cho biết mỗi lần giải mã là cho dữ liệu nào. Vì hiện rõ nên **không được** đặt thông tin bí mật vào context.

Parameter Store và nhiều dịch vụ khác tự gắn context. Parameter Store gắn `PARAMETER_ARN` là ARN của parameter.

#### 4. Envelope encryption

Để mã hoá dữ liệu lớn mà không gửi nó lên KMS, ta dùng hai tầng key:

1. Gọi `GenerateDataKey`. KMS sinh một data key (AES 256-bit) và trả về hai bản: bản rõ và bản đã mã hoá bằng KMS key.
2. Mã hoá dữ liệu ngay trên máy bằng bản rõ của data key, rồi xoá bản rõ khỏi bộ nhớ.
3. Lưu dữ liệu đã mã hoá cùng **bản đã mã hoá** của data key.

Khi giải mã, gửi bản đã mã hoá của data key (vài trăm byte) lên KMS để lấy lại bản rõ, rồi giải mã dữ liệu trên máy. Dữ liệu không bao giờ đi qua KMS; KMS chỉ "bọc" và "mở" data key. S3, EBS, DynamoDB đều mã hoá theo cách này.

Script `lab/kms-35/envelope.py` dùng boto3 và thư viện `cryptography` (AES-GCM):

```python
"""Bài 35: envelope encryption. Mã hoá file lớn bằng data key từ KMS.

    python envelope.py encrypt <file>        -> <file>.env (data key đã mã hoá + nonce + dữ liệu đã mã hoá)
    python envelope.py decrypt <file>.env    -> in sha256 của dữ liệu giải mã được
"""
import hashlib
import json
import os
import sys
import time

import boto3
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

KEY = "alias/todo-config"
CONTEXT = {"purpose": "todo-attachment"}  # phải đưa lại đúng khi giải mã data key
kms = boto3.client("kms", region_name="ap-southeast-1")


def encrypt(path):
    data = open(path, "rb").read()
    t = time.perf_counter()
    # Một lần gọi KMS: nhận data key ở hai dạng, bản rõ và bản đã mã hoá bằng KMS key
    dk = kms.generate_data_key(KeyId=KEY, KeySpec="AES_256", EncryptionContext=CONTEXT)
    t_kms = time.perf_counter() - t
    nonce = os.urandom(12)
    t = time.perf_counter()
    body = AESGCM(dk["Plaintext"]).encrypt(nonce, data, None)  # mã hoá ngay trên máy, không gửi dữ liệu lên KMS
    t_local = time.perf_counter() - t
    del dk["Plaintext"]  # bản rõ của data key không được lưu lại ở đâu
    header = json.dumps({"key": dk["KeyId"], "encrypted_data_key": dk["CiphertextBlob"].hex(),
                         "nonce": nonce.hex(), "context": CONTEXT}).encode()
    with open(path + ".env", "wb") as f:
        f.write(len(header).to_bytes(4, "big") + header + body)
    print(f"plaintext {len(data):,} byte, sha256 {hashlib.sha256(data).hexdigest()[:16]}")
    print(f"GenerateDataKey: {t_kms*1000:.0f} ms, data key đã mã hoá {len(dk['CiphertextBlob'])} byte")
    print(f"AES-GCM trên máy: {t_local*1000:.1f} ms")
    print(f"ghi {path}.env: {4 + len(header) + len(body):,} byte")


def decrypt(path):
    raw = open(path, "rb").read()
    n = int.from_bytes(raw[:4], "big")
    header, body = json.loads(raw[4:4 + n]), raw[4 + n:]
    t = time.perf_counter()
    # Gửi lên KMS chỉ data key đã mã hoá (184 byte), không phải cả file
    key = kms.decrypt(CiphertextBlob=bytes.fromhex(header["encrypted_data_key"]),
                      EncryptionContext=header["context"])["Plaintext"]
    t_kms = time.perf_counter() - t
    data = AESGCM(key).decrypt(bytes.fromhex(header["nonce"]), body, None)
    print(f"Decrypt data key: {t_kms*1000:.0f} ms")
    print(f"plaintext {len(data):,} byte, sha256 {hashlib.sha256(data).hexdigest()[:16]}")


{"encrypt": encrypt, "decrypt": decrypt}[sys.argv[1]](sys.argv[2])
```

Mã hoá một file 1 MB (dữ liệu ngẫu nhiên, đặt tên `report.pdf` cho dễ hình dung), xem phần đầu file kết quả, rồi giải mã:

```
$ python envelope.py encrypt report.pdf
plaintext 1,048,576 byte, sha256 5509f6c34b4d303e
GenerateDataKey: 780 ms, data key đã mã hoá 184 byte
AES-GCM trên máy: 1.0 ms
ghi report.pdf.env: 1,049,161 byte

$ head -c 300 report.pdf.env | tail -c +5 | head -c 296; echo
{"key": "arn:aws:kms:ap-southeast-1:111122223333:key/1aef118b-8bdd-48e8-87ff-b8fe71af3a1f", "encrypted_data_key": "0102030078258e11668d8446d0b230512160c0d8fbf5bc07111bd2f0b12d7b17cf7a5f478d01f7a3777b2a4d8d72c8cfe734eae614bc0000007e307c06092a864886f70d010706a06f306d020100306806092a864886f70d01070

$ python envelope.py decrypt report.pdf.env
Decrypt data key: 690 ms
plaintext 1,048,576 byte, sha256 5509f6c34b4d303e
```

Mã hoá 1 MB trên máy mất 1 ms; hầu hết thời gian là lần gọi KMS đầu tiên của tiến trình (gồm cả thiết lập kết nối HTTPS từ máy tôi ở Việt Nam). File kết quả chỉ lớn hơn bản gốc 585 byte: header chứa data key đã mã hoá và nonce, AES-GCM thêm 16 byte. Giải mã ra đúng sha256 ban đầu. Ai lấy được file `.env` mà không có quyền `kms:Decrypt` trên key thì không đọc được gì.

Thư viện chính thức **AWS Encryption SDK** làm đúng những việc này với định dạng chuẩn, có thêm cache data key và hỗ trợ nhiều key. Trong code thật, nên dùng nó thay vì tự viết.

#### 5. Key policy, IAM và grant

Phần này cho thấy KMS kiểm quyền thế nào, bằng chính todo API.

##### 5.1. Key policy là kiểm soát chính

Với hầu hết dịch vụ, IAM policy là đủ: role có `AdministratorAccess` làm được mọi thứ. KMS thì khác: **key policy là cửa đầu tiên**. IAM policy chỉ có tác dụng khi key policy cho phép account dùng IAM (statement `root` ở mục 2.2).

Để thấy điều này, tôi tạo một key thứ hai bằng CLI với key policy chỉ cho role SSO của tôi các quyền quản trị, không có statement `root`, không có quyền mã hoá:

```
$ cat admin-only-policy.json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Sid": "KeyAdministratorsOnly",
    "Effect": "Allow",
    "Principal": {"AWS": "arn:aws:iam::111122223333:role/aws-reserved/sso.amazonaws.com/ap-southeast-1/AWSReservedSSO_ClaudeLab_b2809c975e8f9722"},
    "Action": ["kms:Create*", "kms:Describe*", "kms:Enable*", "kms:List*", "kms:Put*", "kms:Update*",
               "kms:Revoke*", "kms:Disable*", "kms:Get*", "kms:Delete*", "kms:TagResource", "kms:UntagResource",
               "kms:ScheduleKeyDeletion", "kms:CancelKeyDeletion"],
    "Resource": "*"
  }]
}

$ aws kms create-key --description "Bài 35: key không có statement root" --policy file://admin-only-policy.json --tags TagKey=Project,TagValue=aws-lab --query KeyMetadata.KeyId --output text
68d98155-ff4f-45a3-bb87-2c2a633a3744

$ aws iam list-attached-role-policies --role-name <role SSO của tôi> --query "AttachedPolicies[].PolicyName"
[
    "AdministratorAccess"
]

$ aws kms encrypt --key-id 68d98155-ff4f-45a3-bb87-2c2a633a3744 --plaintext fileb://hello.txt --query KeyId

aws: [ERROR]: An error occurred (AccessDeniedException) when calling the Encrypt operation: User: arn:aws:sts::111122223333:assumed-role/AWSReservedSSO_ClaudeLab_b2809c975e8f9722/<user> is not authorized to perform: kms:Encrypt on resource: arn:aws:kms:ap-southeast-1:111122223333:key/68d98155-ff4f-45a3-bb87-2c2a633a3744 because no resource-based policy allows the kms:Encrypt action

$ aws kms schedule-key-deletion --key-id 68d98155-ff4f-45a3-bb87-2c2a633a3744 --pending-window-in-days 7 --query "{KeyState:KeyState,DeletionDate:DeletionDate}"
{
    "KeyState": "PendingDeletion",
    "DeletionDate": "2026-12-21T00:10:40.156000+07:00"
}
```

Role có `AdministratorAccess` (IAM cho phép `*` trên `*`) vẫn bị từ chối, và thông báo lỗi nói rõ lý do: "no resource-based policy allows". Role vẫn đặt lịch xoá key được, vì key policy có `kms:ScheduleKeyDeletion`.

Một key policy không cho ai quản trị sẽ khiến key không quản lý được nữa. KMS có bước kiểm tra chống tự khoá mình (lockout safety check): nó từ chối key policy không cho chính người gọi quyền `PutKeyPolicy`, trừ khi bạn cố tình bỏ qua bằng `BypassPolicyLockoutSafetyCheck`. Đừng bỏ qua.

##### 5.2. Mã hoá token của app bằng key mới

Tạo token webhook ngẫu nhiên và lưu vào `/todo/prod`, mã hoá bằng `alias/todo-config` thay cho `aws/ssm`. Token đi qua biến shell, không hiện trên màn hình:

```
$ TOKEN=$(aws secretsmanager get-random-password --password-length 32 --exclude-punctuation --query RandomPassword --output text)
$ aws ssm put-parameter --name /todo/prod/webhook_token --type SecureString --key-id alias/todo-config --value "$TOKEN" --description "Token gửi webhook"
{
    "Version": 1,
    "Tier": "Standard"
}

$ aws ssm describe-parameters --parameter-filters Key=Name,Values=/todo/prod/webhook_token --query "Parameters[0].{Type:Type,KeyId:KeyId}"
{
    "Type": "SecureString",
    "KeyId": "alias/todo-config"
}
```

Tôi ghi parameter lúc 23:57:52. Máy app có quyền đọc mọi parameter dưới `/todo/prod` (Bài 34), nhưng chưa có quyền gì trên key mới. Lần đọc lại tiếp theo (app đọc lại mỗi 60 giây) trong log của một máy:

```
Dec 13 16:58:47 ip-10-0-11-11.ap-southeast-1.compute.internal python3[2190]: config refresh failed: An error occurred (AccessDeniedException) when calling the GetParametersByPath operation: User: arn:aws:sts::111122223333:assumed-role/todo-asg-app-role/i-06d92077b24eeb1cc is not authorized to perform: kms:Decrypt on resource: arn:aws:kms:ap-southeast-1:111122223333:key/1aef118b-8bdd-48e8-87ff-b8fe71af3a1f because no identity-based policy allows the kms:Decrypt action (Service: AWSKMS; Status Code: 400; Error Code: AccessDeniedException; Request ID: 1ecba410-0c0c-41e8-a1be-c6d162f05eee; Proxy: null)
```

(Giờ trong log là UTC; 16:58:47 là 23:58:47 giờ Việt Nam.) Có hai điều đáng chú ý:

- Chỉ **một** parameter không giải mã được nhưng **cả** lệnh `GetParametersByPath` thất bại; app không đọc được cả `notice`. Nhờ cách viết ở Bài 34 (lỗi khi đọc lại thì giữ giá trị cũ), app vẫn chạy với cấu hình đã có. Nhưng nếu một máy mới khởi động lúc này, nó sẽ dừng ngay vì không đọc được cấu hình.
- Lỗi nói "no identity-based policy allows": key policy đã cho phép dùng IAM (statement `root`), chỉ còn thiếu IAM policy cho role của app.

Đây là kiểu sự cố hay gặp: một người thêm SecureString với key mới vào nhánh cấu hình mà không cấp quyền cho app. Thứ tự đúng là cấp quyền trước, ghi parameter sau.

##### 5.3. Cấp quyền giải mã, chỉ qua Parameter Store

App không gọi KMS trực tiếp; nó gọi Parameter Store, và Parameter Store gọi KMS **dưới danh nghĩa của app**. Vì vậy role của app cần `kms:Decrypt` trên key. Nhưng ta không muốn app dùng quyền đó để giải mã thứ khác bằng key này. Hai điều kiện thu hẹp quyền: `kms:ViaService` chỉ cho giải mã khi request đi qua Parameter Store, và `kms:EncryptionContext:PARAMETER_ARN` chỉ cho giải mã parameter dưới `/todo/prod`.

Thêm vào `infra/asg/iam.tf`:

```hcl
# Bài 35: giải mã SecureString mã hoá bằng customer managed key.
# Hai điều kiện thu hẹp quyền: chỉ khi request đi qua Parameter Store (kms:ViaService),
# và chỉ cho parameter dưới config_path (SSM đặt ARN của parameter vào encryption context).
data "aws_iam_policy_document" "config_kms" {
  count = var.config_kms_key_arn == "" ? 0 : 1
  statement {
    actions   = ["kms:Decrypt"]
    resources = [var.config_kms_key_arn]
    condition {
      test     = "StringEquals"
      variable = "kms:ViaService"
      values   = ["ssm.${var.region}.amazonaws.com"]
    }
    condition {
      test     = "StringLike"
      variable = "kms:EncryptionContext:PARAMETER_ARN"
      values   = ["arn:aws:ssm:${var.region}:${data.aws_caller_identity.me.account_id}:parameter${var.config_path}/*"]
    }
  }
}

resource "aws_iam_role_policy" "config_kms" {
  count  = var.config_kms_key_arn == "" ? 0 : 1
  name   = "todo-config-kms"
  role   = aws_iam_role.app.id
  policy = data.aws_iam_policy_document.config_kms[0].json
}
```

Biến `config_kms_key_arn` (mặc định rỗng) thêm vào `variables.tf`, giá trị là output `key_arn` của `infra/kms`, đặt trong `terraform.tfvars`. Plan chỉ có một dòng tạo `aws_iam_role_policy.config_kms[0]`; launch template không đổi nên không phải thay máy. Apply lúc 23:59:48:

```
aws_iam_role_policy.config_kms[0]: Creation complete after 2s [id=todo-asg-app-role:todo-config-kms]
Apply complete! Resources: 1 added, 0 changed, 0 destroyed.
```

Hai máy app ở lần đọc lại kế tiếp:

```
# 00:01:08
ip-10-0-10-143 17:00:47 Bảo trì lúc 02:00 sáng mai
ip-10-0-11-11 17:00:47 Bảo trì lúc 02:00 sáng mai
```

`loaded_at` là 17:00:47 UTC (00:00:47 giờ Việt Nam), lần đọc lại đầu tiên sau khi có quyền. Lần trước đó (16:59:47) vẫn còn báo lỗi, ngay trước lúc apply. App tự hồi phục mà không phải khởi động lại.

##### 5.4. Gọi KMS trực tiếp từ máy app

Từ máy app (vào bằng EC2 Instance Connect Endpoint), đọc token qua Parameter Store, rồi thử giải mã `hello.enc` ở mục 3.1 bằng cách gọi KMS trực tiếp. Lần đầu, lệnh `aws kms decrypt` treo không trả về: subnet private không có NAT, và chưa có đường nào tới KMS. Parameter Store thì gọi được vì có interface endpoint từ Bài 34, và chính Parameter Store (chạy ở phía AWS) gọi KMS, không phải máy app.

Muốn máy app gọi KMS trực tiếp (ví dụ để làm envelope encryption ngay trên máy), cần thêm interface endpoint cho KMS. Trong `infra/network`, tôi thêm biến `enable_kms_endpoint` và gộp `kms` vào danh sách dịch vụ của resource endpoint sẵn có:

```hcl
locals {
  private_subnet_ids = [for k, s in aws_subnet.this : s.id if !var.subnets[k].public]
  ssm_services = setunion(
    var.enable_ssm_endpoints ? ["ssm", "ssmmessages", "ec2messages"] : [],
    var.enable_kms_endpoint ? ["kms"] : [], # Bài 35: gọi KMS trực tiếp từ subnet private
  )
}
```

```
aws_vpc_endpoint.ssm["kms"]: Creation complete after 43s [id=vpce-00049d75408b54a46]
Apply complete! Resources: 1 added, 0 changed, 0 destroyed.
```

Lần thử ngay sau khi apply vẫn treo. Vài phút sau, tên `kms.ap-southeast-1.amazonaws.com` trên máy app đã trỏ về hai IP private của endpoint:

```
$ getent hosts kms.ap-southeast-1.amazonaws.com
10.0.11.10      kms.ap-southeast-1.amazonaws.com
10.0.10.103     kms.ap-southeast-1.amazonaws.com
```

Giờ lệnh không treo nữa, nhưng bị từ chối:

```
$ aws ssm get-parameter --name /todo/prod/webhook_token --with-decryption --query "{Type:Parameter.Type,Length:length(Parameter.Value)}"
{
    "Type": "SecureString",
    "Length": 32
}

$ aws kms decrypt --ciphertext-blob fileb:///tmp/hello.enc --query Plaintext --output text

aws: [ERROR]: An error occurred (AccessDeniedException) when calling the Decrypt operation: User: arn:aws:sts::111122223333:assumed-role/todo-asg-app-role/i-06d92077b24eeb1cc is not authorized to perform: kms:Decrypt on resource: arn:aws:kms:ap-southeast-1:111122223333:key/1aef118b-8bdd-48e8-87ff-b8fe71af3a1f because no identity-based policy allows the kms:Decrypt action
```

Cùng role, cùng key, cùng thao tác `kms:Decrypt`: qua Parameter Store thì được (token dài 32 ký tự, tôi chỉ in độ dài), gọi thẳng thì không, vì điều kiện `kms:ViaService` không thoả. Nếu ai đó lấy được credential của máy app, họ cũng chỉ giải mã được parameter dưới `/todo/prod`, không giải mã được dữ liệu khác mã hoá bằng key này.

##### 5.5. Grant

**Grant** là cách thứ ba cấp quyền trên key, bên cạnh key policy và IAM. Một grant cho một principal (grantee) một vài thao tác trên một key, không cần sửa policy nào, và được thu hồi bằng một lệnh. Các dịch vụ AWS dùng grant rất nhiều: khi gắn một ổ EBS mã hoá vào máy, EBS tạo grant để giải mã data key của ổ đó, và retire grant khi ổ được tháo ra.

Tạo grant cho role của app được `Decrypt` trên key, thử lại trên máy app, rồi revoke:

```
$ date
00:07:34
$ aws kms create-grant --key-id alias/todo-config --grantee-principal arn:aws:iam::111122223333:role/todo-asg-app-role --operations Decrypt --name todo-app-decrypt-lab --query GrantId --output text
4b82a21332ddb8359bdd3c40cb30edf7a74b44ed5be158fdbe6c73502e3d7ba0

$ aws kms list-grants --key-id 1aef118b-8bdd-48e8-87ff-b8fe71af3a1f --query "Grants[].{Name:Name,Grantee:GranteePrincipal,Operations:Operations,Created:CreationDate}"
[
    {
        "Name": "todo-app-decrypt-lab",
        "Grantee": "arn:aws:iam::111122223333:role/todo-asg-app-role",
        "Operations": [
            "Decrypt"
        ],
        "Created": "2026-12-14T00:07:23+07:00"
    }
]

# trên máy app, 00:07:35
$ aws kms decrypt --ciphertext-blob fileb:///tmp/hello.enc --query Plaintext --output text | base64 -d
xin chào KMS

$ aws kms revoke-grant --key-id alias/todo-config --grant-id <GrantId ở trên>
```

Có grant, máy app giải mã thẳng được, dù IAM policy của nó vẫn có điều kiện `kms:ViaService`. Grant là một nguồn quyền độc lập.

Sau khi revoke, tôi thử lại trên máy app mỗi 10 giây:

```
# 00:07:59, khoảng 20 giây sau khi revoke
$ aws kms decrypt --ciphertext-blob fileb:///tmp/hello.enc --query Plaintext --output text
eGluIGNow6BvIEtNUw==

# 00:08:13
AccessDeniedException
```

Grant đã thu hồi vẫn dùng được thêm khoảng 20 tới 35 giây. Tạo và thu hồi grant có **eventual consistency**. Chiều tạo mới có cách xử lý: `CreateGrant` trả về một **grant token**, truyền token đó vào lệnh gọi để dùng grant ngay. Chiều thu hồi thì không, nên đừng dựa vào revoke để chặn tức thì; muốn chặn ngay mọi thứ, disable key (mục 6.2).

##### 5.6. Encryption context trong CloudTrail

Mọi lần dùng key đều nằm trong CloudTrail. Lọc các sự kiện `Decrypt` của 20 phút vừa qua, giữ bốn sự kiện tiêu biểu:

```
$ aws cloudtrail lookup-events --lookup-attributes AttributeKey=EventName,AttributeValue=Decrypt ...   # lọc 4 sự kiện
{
 "eventTime": "2026-12-13T17:08:48Z",
 "principal": "arn:aws:sts::111122223333:assumed-role/todo-asg-app-role/i-0dedd0cae6470ab22",
 "sourceIPAddress": "AWS Internal",
 "errorCode": null,
 "encryptionContext": {
  "PARAMETER_ARN": "arn:aws:ssm:ap-southeast-1:111122223333:parameter/todo/prod/webhook_token"
 }
}
{
 "eventTime": "2026-12-13T17:08:13Z",
 "principal": "arn:aws:sts::111122223333:assumed-role/todo-asg-app-role/i-06d92077b24eeb1cc",
 "sourceIPAddress": "10.0.11.11",
 "errorCode": "AccessDenied",
 "encryptionContext": null
}
{
 "eventTime": "2026-12-13T17:08:03Z",
 "principal": "arn:aws:sts::111122223333:assumed-role/todo-asg-app-role/i-06d92077b24eeb1cc",
 "sourceIPAddress": "10.0.11.11",
 "errorCode": null,
 "encryptionContext": null
}
{
 "eventTime": "2026-12-13T16:57:22Z",
 "principal": "arn:aws:sts::111122223333:assumed-role/AWSReservedSSO_ClaudeLab_b2809c975e8f9722/<user>",
 "sourceIPAddress": "14.191.x.x",
 "errorCode": null,
 "encryptionContext": {
  "owner": "u01",
  "purpose": "todo-note"
 }
}
```

Đọc từ dưới lên:

- 16:57:22: tôi giải mã `note.enc` từ máy mình; context `owner=u01` hiện rõ.
- 17:08:03 và 17:08:13: máy app gọi KMS thẳng (IP private `10.0.11.11`, qua endpoint), lần đầu còn được nhờ grant chưa hết hiệu lực, lần sau bị từ chối.
- 17:08:48: máy app thứ hai đọc cấu hình. `sourceIPAddress` là "AWS Internal" vì Parameter Store gọi KMS, nhưng principal vẫn là role của máy app, và context cho biết chính xác parameter nào được giải mã.

Đó là lý do encryption context hữu ích cho audit, và cũng là lý do không được đặt bí mật vào đó.

#### 6. Vòng đời của key

##### 6.1. Rotation

Rotation tạo **key material** mới cho cùng một key. Key ID, ARN, alias, policy giữ nguyên; dữ liệu mới được mã hoá bằng material mới; material cũ được giữ lại để giải mã dữ liệu cũ. Vì vậy không phải mã hoá lại dữ liệu cũ, và code không phải đổi gì.

Key đã bật automatic rotation với chu kỳ 365 ngày. Chu kỳ đặt được trong một khoảng nhất định:

```
$ aws kms enable-key-rotation --key-id 1aef118b-8bdd-48e8-87ff-b8fe71af3a1f --rotation-period-in-days 30

aws: [ERROR]: An error occurred (ParamValidation): Parameter validation failed:
Invalid value for parameter RotationPeriodInDays, value: 30, valid min value: 90

$ aws kms enable-key-rotation --key-id 1aef118b-8bdd-48e8-87ff-b8fe71af3a1f --rotation-period-in-days 3000

aws: [ERROR]: An error occurred (ValidationException) when calling the EnableKeyRotation operation: 1 validation error detected: Value '3000' at 'rotationPeriodInDays' failed to satisfy constraint: Member must have value less than or equal to 2560
```

Chu kỳ từ 90 tới 2560 ngày. Ngoài lịch tự động, có thể xoay ngay (on-demand), ví dụ khi nghi key material bị lộ:

```
$ aws kms rotate-key-on-demand --key-id 1aef118b-8bdd-48e8-87ff-b8fe71af3a1f
{
    "KeyId": "arn:aws:kms:ap-southeast-1:111122223333:key/1aef118b-8bdd-48e8-87ff-b8fe71af3a1f"
}

$ aws kms list-key-rotations --key-id 1aef118b-8bdd-48e8-87ff-b8fe71af3a1f
{
    "Rotations": [
        {
            "KeyId": "arn:aws:kms:ap-southeast-1:111122223333:key/1aef118b-8bdd-48e8-87ff-b8fe71af3a1f",
            "KeyMaterialId": "11ebd451b04ab65bc1bf8b8c8872ea700fe093cd8a8c85bbe99b17f7090d98d4",
            "KeyMaterialState": "CURRENT",
            "RotationDate": "2026-12-14T00:08:29.193000+07:00",
            "RotationType": "ON_DEMAND"
        }
    ]
}

$ aws kms get-key-rotation-status --key-id 1aef118b-8bdd-48e8-87ff-b8fe71af3a1f
{
    "KeyRotationEnabled": true,
    "KeyId": "arn:aws:kms:ap-southeast-1:111122223333:key/1aef118b-8bdd-48e8-87ff-b8fe71af3a1f",
    "RotationPeriodInDays": 365,
    "NextRotationDate": "2027-12-13T23:56:23.202000+07:00"
}

$ aws kms decrypt --ciphertext-blob fileb://hello.enc --query Plaintext --output text | base64 -d   # ciphertext tạo trước khi rotate
xin chào KMS
```

Xoay ngay không làm lệch lịch tự động (`NextRotationDate` vẫn như cũ). `hello.enc`, mã hoá bằng material cũ trước khi rotate, vẫn giải mã bình thường. Token trong Parameter Store cũng vậy: app vẫn đọc được mà không cần ghi lại parameter.

Tab **Key material and rotations** trên console cho thấy hai key material (bản mới `Current`, bản gốc `Non current`) và giới hạn số lần xoay ngay:

![Tab Key material and rotations: automatic rotation Enabled 365 ngày, on-demand còn 24 lần, hai key material Current và Non current](/assets/images/post_258/console-03-rotation.jpg)

Mỗi key xoay ngay được tối đa 25 lần. Về giá, lần rotation thứ nhất và thứ hai mỗi lần cộng thêm 1 USD mỗi tháng cho key đó; từ lần thứ ba không cộng nữa. Key trong lab giờ tính 2 USD mỗi tháng (theo giờ).

Rotation chỉ áp dụng cho key đối xứng mà KMS tự sinh material. Key asymmetric, key HMAC và key trong custom key store không tự xoay được; với chúng, "rotation" là tạo key mới và chuyển alias sang key đó. Key có material import từ ngoài chỉ xoay ngay được, không tự động.

##### 6.2. Disable

Disable làm key ngừng mọi thao tác mã hoá và giải mã ngay, nhưng không mất gì, và enable lại được. Đây là cách "chặn khẩn cấp" khi nghi có người dùng key trái phép.

```
# 00:08:54
$ aws kms disable-key --key-id 1aef118b-8bdd-48e8-87ff-b8fe71af3a1f

$ aws kms describe-key --key-id alias/todo-config --query KeyMetadata.KeyState
"Disabled"

$ aws kms decrypt --ciphertext-blob fileb://hello.enc --query Plaintext --output text

aws: [ERROR]: An error occurred (DisabledException) when calling the Decrypt operation: arn:aws:kms:ap-southeast-1:111122223333:key/1aef118b-8bdd-48e8-87ff-b8fe71af3a1f is disabled.

$ aws ssm get-parameter --name /todo/prod/webhook_token --with-decryption --query Parameter.Type

aws: [ERROR]: An error occurred (InvalidKeyId) when calling the GetParameter operation: arn:aws:kms:ap-southeast-1:111122223333:key/1aef118b-8bdd-48e8-87ff-b8fe71af3a1f is disabled. (Service: AWSKMS; Status Code: 400; Error Code: DisabledException; Request ID: f2e7b20f-e371-4611-8b7c-aaeb9ba957c0; Proxy: null)

$ aws ssm get-parameter --name /todo/prod/webhook_token --query Parameter.Type
"SecureString"
```

Đọc parameter không giải mã vẫn được (chỉ nhận ciphertext); giải mã thì không. App lại rơi vào tình trạng ở mục 5.2, lần này với lỗi khác:

```
# 00:10:06
ip-10-0-11-11 17:08:48 Bảo trì lúc 02:00 sáng mai
ip-10-0-11-11 17:08:48 Bảo trì lúc 02:00 sáng mai

Dec 13 17:09:48 ip-10-0-11-11.ap-southeast-1.compute.internal python3[2190]: config refresh failed: An error occurred (InvalidKeyId) when calling the GetParametersByPath operation: arn:aws:kms:ap-southeast-1:111122223333:key/1aef118b-8bdd-48e8-87ff-b8fe71af3a1f is disabled. (Service: AWSKMS; Status Code: 400; Error Code: DisabledException; Request ID: 5e0c44fb-703b-47b4-a764-00f00db09ff3; Proxy: null)

$ aws kms enable-key --key-id 1aef118b-8bdd-48e8-87ff-b8fe71af3a1f
```

Lần đọc lại 17:09:48 UTC thất bại, app giữ cấu hình đọc lúc 17:08:48. Enable lại lúc 00:10:10 thì mọi thứ trở lại bình thường. Chỉ customer managed key mới disable được; AWS managed key thì không.

##### 6.3. Đặt lịch xoá và huỷ

Xoá key là thao tác nguy hiểm nhất trong KMS: key mất thì mọi dữ liệu mã hoá bằng nó **mất vĩnh viễn**, không ai (kể cả AWS) giải mã được nữa. Vì vậy KMS không xoá ngay mà đặt lịch xoá sau một thời gian chờ:

```
$ aws kms schedule-key-deletion --key-id 1aef118b-8bdd-48e8-87ff-b8fe71af3a1f --pending-window-in-days 6

aws: [ERROR]: An error occurred (ValidationException) when calling the ScheduleKeyDeletion operation: PendingWindowInDays must be between 7 and 30

$ aws kms schedule-key-deletion --key-id 1aef118b-8bdd-48e8-87ff-b8fe71af3a1f --pending-window-in-days 7
{
    "KeyId": "arn:aws:kms:ap-southeast-1:111122223333:key/1aef118b-8bdd-48e8-87ff-b8fe71af3a1f",
    "DeletionDate": "2026-12-21T00:10:17.137000+07:00",
    "KeyState": "PendingDeletion",
    "PendingWindowInDays": 7
}

$ aws kms decrypt --ciphertext-blob fileb://hello.enc --query Plaintext --output text

aws: [ERROR]: An error occurred (KMSInvalidStateException) when calling the Decrypt operation: arn:aws:kms:ap-southeast-1:111122223333:key/1aef118b-8bdd-48e8-87ff-b8fe71af3a1f is pending deletion.

$ aws kms cancel-key-deletion --key-id 1aef118b-8bdd-48e8-87ff-b8fe71af3a1f
{
    "KeyId": "arn:aws:kms:ap-southeast-1:111122223333:key/1aef118b-8bdd-48e8-87ff-b8fe71af3a1f"
}

$ aws kms describe-key --key-id 1aef118b-8bdd-48e8-87ff-b8fe71af3a1f --query "KeyMetadata.{KeyState:KeyState,DeletionDate:DeletionDate}"
{
    "KeyState": "Disabled",
    "DeletionDate": null
}

$ aws kms enable-key --key-id 1aef118b-8bdd-48e8-87ff-b8fe71af3a1f

$ aws kms describe-key --key-id 1aef118b-8bdd-48e8-87ff-b8fe71af3a1f --query KeyMetadata.KeyState
"Enabled"
```

Diễn biến:

- Thời gian chờ từ 7 tới 30 ngày, mặc định 30. Giống recovery window của Secrets Manager ở Bài 34.
- Trong thời gian chờ, key ở trạng thái `PendingDeletion` và **không dùng được**. App lỗi ngay, và đó là tín hiệu để phát hiện xoá nhầm trước khi quá muộn. Có thể đặt CloudWatch alarm cho các lần gọi tới key đang chờ xoá.
- `cancel-key-deletion` đưa key về trạng thái **Disabled**, không phải Enabled. Phải `enable-key` thêm một lần. Đây là chỗ hay bị quên khi xử lý sự cố.
- Key đang chờ xoá không tính phí theo tháng.

Trước khi xoá một key, nên disable nó một thời gian và theo dõi CloudTrail xem còn ai dùng không. Disable đảo ngược được bất cứ lúc nào; xoá thì không.

#### 7. Những điều cần biết thêm cho đề thi

Lab không làm các phần dưới đây, nhưng đề SAA hay hỏi:

- **Multi-Region key**: một nhóm key ở nhiều region có cùng key material và cùng key ID (bắt đầu bằng `mrk-`). Dữ liệu mã hoá ở region này giải mã được ở region kia mà không phải gọi chéo region. Dùng cho dữ liệu chép giữa các region (DynamoDB Global Tables, S3 replication) khi mã hoá phía client. Key không tự chép: bạn tạo key chính rồi `ReplicateKey` sang từng region; mỗi replica có policy, grant, alias riêng và tính 1 USD mỗi tháng. Key single-Region không chuyển thành Multi-Region được.
- **Key là tài nguyên của một region**: không dùng key ở `ap-southeast-1` để giải mã ở `ap-northeast-1`. Khi chép snapshot EBS hay AMI mã hoá sang region khác, dịch vụ giải mã bằng key ở region nguồn và mã hoá lại bằng một key ở region đích. Replica secret ở Bài 34 cũng dùng key ở region của replica.
- **Chia sẻ dữ liệu mã hoá sang account khác**: AWS managed key không chia sẻ được vì không sửa được policy. Muốn chia sẻ snapshot mã hoá, phải dùng customer managed key và thêm account kia vào key policy.
- **Quota**: các thao tác mã hoá đối xứng (Encrypt, Decrypt, GenerateDataKey...) dùng chung một giới hạn cho mỗi account mỗi region, ở Singapore là 20.000 request mỗi giây. Vượt quá thì bị throttle. Cách xử lý: cache data key (AWS Encryption SDK có sẵn), dùng S3 Bucket Key để giảm số lần S3 gọi KMS, hoặc xin tăng quota.
- **Imported key material, CloudHSM, external key store**: khi quy định bắt key phải sinh ở ngoài AWS hoặc nằm trong HSM single-tenant. **CloudHSM** là HSM riêng của bạn, bạn tự quản lý key và người dùng; KMS chạy trên HSM dùng chung do AWS quản lý.

#### 8. Kiểm tra

##### 8.1. Đọc lại cấu hình

| Thành phần | Cấu hình | Vì sao |
|---|---|---|
| Key | `alias/todo-config`, symmetric, single-Region, rotation 365 ngày, chờ xoá 7 ngày | Key riêng cho cấu hình bí mật của app |
| Key policy | Một statement `root` (cho IAM quyết định) | Quyền cấp bằng IAM trong từng stack |
| Parameter | `/todo/prod/webhook_token`, SecureString, mã hoá bằng `alias/todo-config` | Token tạo bằng CLI, không nằm trong Terraform |
| Quyền của app | `kms:Decrypt` trên key, điều kiện `kms:ViaService` = SSM và `PARAMETER_ARN` dưới `/todo/prod/` | Chỉ giải mã được cấu hình của mình, chỉ qua Parameter Store |
| Mạng | Interface endpoint `kms` thêm vào cạnh endpoint SSM | Máy app gọi KMS trực tiếp (envelope encryption, grant) |
| Envelope | `envelope.py`: GenerateDataKey + AES-GCM, context `purpose=todo-attachment` | Mã hoá dữ liệu lớn hơn 4 KB |

##### 8.2. Chạy script kiểm tra

```bash
#!/bin/bash
# Kiểm tra lab Bài 35. Dùng: DOMAIN=example.com bash check-35.sh
D=${DOMAIN:?đặt DOMAIN}; R=${AWS_REGION:-ap-southeast-1}; P=0; F=0
ok(){ echo "PASS  $1"; P=$((P+1)); }; no(){ echo "FAIL  $1"; F=$((F+1)); }

k=$(aws kms describe-key --key-id alias/todo-config --query "KeyMetadata.[KeyManager,KeyState]" --output text)
[ "$k" = "CUSTOMER	Enabled" ] && ok "1. alias/todo-config là customer managed key, đang Enabled" || no "1. key: $k"
KID=$(aws kms describe-key --key-id alias/todo-config --query KeyMetadata.KeyId --output text)

r=$(aws kms get-key-rotation-status --key-id $KID --query KeyRotationEnabled --output text)
[ "$r" = True ] && ok "2. automatic rotation bật" || no "2. rotation: $r"

s=$(aws kms get-key-policy --key-id $KID --query Policy --output text | python3 -c "import json,sys; print([x.get('Sid') for x in json.load(sys.stdin)['Statement'] if str(x['Principal'].get('AWS','')).endswith(':root')])")
[ "$s" = "['EnableIAMPolicies']" ] && ok "3. key policy cho phép IAM policy cấp quyền (statement root)" || no "3. key policy: $s"

t=$(aws ssm describe-parameters --parameter-filters Key=Name,Values=/todo/prod/webhook_token --query "Parameters[0].[Type,KeyId]" --output text)
[ "$t" = "SecureString	alias/todo-config" ] && ok "4. /todo/prod/webhook_token mã hoá bằng alias/todo-config" || no "4. parameter: $t"

c=$(aws iam get-role-policy --role-name todo-asg-app-role --policy-name todo-config-kms --query "PolicyDocument.Statement[0].Condition.StringEquals" --output text)
[ "$c" = "ssm.$R.amazonaws.com" ] && ok "5. app chỉ giải mã được qua Parameter Store (kms:ViaService)" || no "5. condition: $c"

age=$(curl -s https://todo.$D/api/info | python3 -c "
import json,sys,datetime as d
t=json.load(sys.stdin)['config']['loaded_at']; n=d.datetime.utcnow()
l=d.datetime.combine(n.date(), d.time.fromisoformat(t)); print(int((n-l).total_seconds()) % 86400)")
[ "$age" -lt 90 ] && ok "6. app đọc lại cấu hình (có SecureString) thành công ${age}s trước" || no "6. lần đọc cuối cách đây ${age}s"

W=$(mktemp -d); head -c 200000 /dev/urandom > $W/f; ${PY:-python3} envelope.py encrypt $W/f > /dev/null && a=$(shasum -a 256 < $W/f) && \
b=$(${PY:-python3} envelope.py decrypt $W/f.env | grep sha256 | awk '{print $NF}')
[ "${a:0:16}" = "$b" ] && ok "7. envelope encryption: giải mã ra đúng dữ liệu (sha256 $b)" || no "7. envelope: ${a:0:16} vs $b"

g=$(aws kms list-grants --key-id $KID --query "length(Grants)")
[ "$g" = 0 ] && ok "8. không còn grant thử nghiệm trên key" || no "8. còn $g grant"

echo "Kết quả: $P PASS, $F FAIL"
```

```
PASS  1. alias/todo-config là customer managed key, đang Enabled
PASS  2. automatic rotation bật
PASS  3. key policy cho phép IAM policy cấp quyền (statement root)
PASS  4. /todo/prod/webhook_token mã hoá bằng alias/todo-config
PASS  5. app chỉ giải mã được qua Parameter Store (kms:ViaService)
PASS  6. app đọc lại cấu hình (có SecureString) thành công 45s trước
PASS  7. envelope encryption: giải mã ra đúng dữ liệu (sha256 97481a2ea8833d7c)
PASS  8. không còn grant thử nghiệm trên key
Kết quả: 8 PASS, 0 FAIL
```

#### Dọn tài nguyên

Bài này khép lại phần dữ liệu và bảo mật của batch; bài sau (Cognito) dựng lại những gì cần. Tôi xoá toàn bộ tài nguyên đang tính tiền, đọc `terraform plan -destroy` của từng stack trước khi apply.

Đầu tiên là parameter tạo bằng CLI (Terraform không quản lý nó), rồi các stack không phụ thuộc nhau:

```
$ aws ssm delete-parameter --name /todo/prod/webhook_token

== infra/config
aws_ssm_parameter.notice: Destruction complete after 1s
aws_ssm_parameter.ddb_table: Destruction complete after 1s
aws_ssm_parameter.cors_origin: Destruction complete after 1s
Apply complete! Resources: 0 added, 0 changed, 3 destroyed.
== infra/dynamodb
aws_dynamodb_table.todos: Destruction complete after 7s
Apply complete! Resources: 0 added, 0 changed, 1 destroyed.
== infra/kms
aws_kms_alias.config: Destruction complete after 0s
aws_kms_key.config: Destruction complete after 0s
Apply complete! Resources: 0 added, 0 changed, 2 destroyed.

$ aws kms describe-key --key-id 1aef118b-8bdd-48e8-87ff-b8fe71af3a1f --query "KeyMetadata.{KeyState:KeyState,DeletionDate:DeletionDate}"
{
    "KeyState": "PendingDeletion",
    "DeletionDate": "2026-12-21T00:19:04.208000+07:00"
}
```

`terraform destroy` trên `aws_kms_key` không xoá key ngay mà đặt lịch xoá với `deletion_window_in_days = 7`. Key thử ở mục 5.1 cũng đang chờ xoá tới ngày 20. Cả hai không tính phí trong thời gian chờ.

`infra/web` (CloudFront, bucket frontend, chứng chỉ ở us-east-1, bản ghi DNS) mất khoảng 4 phút, chủ yếu chờ CloudFront tắt. Sau đó mới tới `infra/asg`, vì `infra/web` có listener rule gắn vào ALB của `infra/asg`. Trong lúc đó, tắt các interface endpoint trong `infra/network/terraform.tfvars`:

```hcl
enable_ssm_endpoints = false # Bài 34 bật; tắt sau batch 9 để không tính tiền theo giờ
enable_kms_endpoint  = false # Bài 35 bật; tắt sau batch 9
```

```
aws_vpc_endpoint.ssm["ssm"]: Destruction complete after 1m51s
aws_vpc_endpoint.ssm["ssmmessages"]: Destruction complete after 1m51s
aws_vpc_endpoint.ssm["ec2messages"]: Destruction complete after 2m1s
aws_vpc_endpoint.ssm["kms"]: Destruction complete after 2m1s
aws_security_group.endpoints[0]: Destruction complete after 1s
Apply complete! Resources: 0 added, 0 changed, 6 destroyed.
```

Destroy `infra/asg` treo ở security group của máy app hơn 12 phút. Nguyên nhân là EC2 Instance Connect Endpoint tôi tạo bằng CLI để vào máy app: security group của nó có rule outbound cổng 22 trỏ tới security group của app, và security group của app có rule inbound trỏ ngược lại. Security group còn được rule khác tham chiếu thì không xoá được. Xoá EICE, gỡ rule outbound đó, thì Terraform xoá tiếp được ngay:

```
$ aws ec2 delete-instance-connect-endpoint --instance-connect-endpoint-id eice-05c4f734b5ee3d648 --query "InstanceConnectEndpoint.State"
"delete-in-progress"

$ aws ec2 revoke-security-group-egress --group-id sg-06ce52667e0897722 --security-group-rule-ids sgr-00981f5ec9560a2ea --query Return
true

aws_security_group.app: Destruction complete after 13m12s

Apply complete! Resources: 0 added, 0 changed, 25 destroyed.

$ aws ec2 delete-security-group --group-id sg-06ce52667e0897722
{
    "Return": true,
    "GroupId": "sg-06ce52667e0897722"
}
```

Bài học: tài nguyên tạo bằng tay mà tham chiếu tới tài nguyên của Terraform sẽ chặn `terraform destroy`. Gỡ chúng trước.

Cuối cùng, đếm những gì còn lại bằng `lab/kms-35/leftover.sh`:

```
EC2 instance (chưa terminate)                             0
Load balancer                                              0
Auto Scaling Group                                         0
EICE                                                       0
Interface endpoint                                         0
DynamoDB table (Singapore)                                 0
DynamoDB table (Tokyo)                                     0
DynamoDB backup                                            0
DAX cluster                                                0
Parameter dưới /todo                                       0
Secret (Singapore, gồm chờ xoá)                            0
Secret (Tokyo)                                             0
KMS customer key Enabled/Disabled                          0
  (ghi chú) KMS key PendingDeletion                        2
ACM certificate (Singapore)                                0
CloudFront distribution                                    0
S3 bucket todo-*                                           0
  (ghi chú) bản ghi trong hosted zone (chỉ NS, SOA)        NS,SOA
```

Còn giữ hosted zone (0,50 USD mỗi tháng) và stack `infra/network` (VPC, subnet, route table, gateway endpoint cho S3 và DynamoDB đều miễn phí).

#### Tóm tắt

- **KMS** giữ key và thực hiện mã hoá, giải mã; key material không rời KMS. Mọi lần dùng key đều qua kiểm tra quyền và nằm trong CloudTrail.
- Ba loại key: **AWS owned** (không thấy, miễn phí), **AWS managed** (`aws/<dịch vụ>`, xem được nhưng không sửa, tự xoay mỗi năm), **customer managed** (bạn kiểm soát tất cả, 1 USD mỗi tháng).
- **Encrypt** nhận tối đa 4 KB. Ciphertext chứa thông tin key nên Decrypt không cần KeyId.
- **Encryption context** ràng buộc với ciphertext, phải đưa lại đúng khi giải mã, dùng được trong điều kiện policy, hiện rõ trong CloudTrail nên không chứa bí mật.
- **Envelope encryption**: GenerateDataKey trả data key bản rõ và bản mã hoá; mã hoá dữ liệu trên máy, lưu bản mã hoá của data key cạnh dữ liệu.
- **Key policy là kiểm soát chính**. Statement `root` cho phép IAM policy có tác dụng; thiếu nó thì kể cả `AdministratorAccess` cũng không dùng được key.
- `kms:ViaService` chỉ cho dùng key qua một dịch vụ; `kms:EncryptionContext:<khoá>` thu hẹp theo dữ liệu. Parameter Store gắn context `PARAMETER_ARN`.
- Một SecureString không giải mã được làm hỏng cả `GetParametersByPath`.
- Máy trong subnet private cần **interface endpoint** cho KMS nếu gọi KMS trực tiếp; gọi qua Parameter Store thì chỉ cần endpoint SSM.
- **Grant** cấp quyền tạm thời không cần sửa policy; tạo và thu hồi có eventual consistency (grant token dùng ngay được grant mới).
- **Rotation**: chu kỳ 90 tới 2560 ngày, xoay ngay tối đa 25 lần; giữ material cũ, không phải mã hoá lại. Lần xoay thứ nhất và thứ hai mỗi lần thêm 1 USD mỗi tháng.
- **Disable** chặn ngay, đảo ngược được. **Xoá** có thời gian chờ 7 tới 30 ngày; huỷ lịch xoá để key ở trạng thái Disabled.
- **Multi-Region key** cùng key ID và material ở nhiều region, phải tự chép bằng ReplicateKey.

#### Góc ôn thi SAA

| Đề nói | Nghĩ ngay tới |
|---|---|
| "Kiểm soát ai dùng key, tự đặt chu kỳ rotation, audit, xoá được key" | **Customer managed key** |
| "Mã hoá file lớn hơn 4 KB bằng KMS" | **Envelope encryption** với GenerateDataKey |
| "Admin có toàn quyền IAM nhưng không dùng được key" | **Key policy** không cho phép (thiếu statement root hoặc principal) |
| "Chỉ cho dùng key khi request đi qua S3 / SSM / một dịch vụ cụ thể" | Điều kiện **`kms:ViaService`** |
| "Ràng buộc ciphertext với dữ liệu, audit lần giải mã cho bản ghi nào" | **Encryption context** |
| "Cấp quyền tạm thời trên key cho một dịch vụ hay principal, thu hồi sau" | **Grant** |
| "Xoay key mỗi năm mà không phải mã hoá lại dữ liệu" | **Automatic key rotation** |
| "Xoá nhầm key" | Thời gian chờ 7 tới 30 ngày, **CancelKeyDeletion** rồi EnableKey |
| "Chặn ngay việc dùng key nhưng có thể mở lại" | **Disable key** |
| "Chia sẻ snapshot EBS/RDS mã hoá sang account khác" | Customer managed key, thêm account đích vào **key policy** |
| "Dữ liệu mã hoá phía client cần giải mã ở nhiều region" | **Multi-Region key** |
| "Key phải nằm trong HSM riêng, single-tenant" | **CloudHSM** (hoặc KMS custom key store dùng CloudHSM) |
| "KMS bị throttle khi S3 mã hoá SSE-KMS rất nhiều object" | **S3 Bucket Key**, cache data key, xin tăng quota |

#### Câu hỏi ôn tập

**Câu 1.** Một ứng dụng cần mã hoá các file 50 MB trước khi lưu lên S3, bằng một key trong KMS. Cách nào đúng?

- A. Gọi `Encrypt` của KMS với cả file.
- B. Chia file thành các đoạn 4 KB và gọi `Encrypt` cho từng đoạn.
- C. Gọi `GenerateDataKey`, mã hoá file trên máy bằng data key, lưu data key đã mã hoá cùng file.
- D. Gọi `GenerateDataKeyWithoutPlaintext` rồi mã hoá file bằng kết quả trả về.

<details markdown="1">
<summary>Đáp án</summary>

**C.** Đây là envelope encryption (mục 4). A không làm được vì `Encrypt` nhận tối đa 4.096 byte (mục 3.1). B chạy được nhưng tạo hàng chục nghìn request, chậm và tốn tiền. D chỉ trả bản đã mã hoá của data key, không có bản rõ để mã hoá dữ liệu; nó dùng khi muốn chuẩn bị data key trước để dùng sau.
</details>

**Câu 2.** Một kỹ sư có IAM policy `AdministratorAccess` nhưng gọi `Decrypt` với một customer managed key thì bị `AccessDeniedException` với thông báo "no resource-based policy allows". Nguyên nhân có khả năng nhất?

- A. Key đang bị disable.
- B. Key policy không có statement cho account (principal `root`) và cũng không nêu tên kỹ sư.
- C. Thiếu interface endpoint cho KMS.
- D. Key đã được rotation.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Key policy là kiểm soát chính; nếu nó không cho phép account dùng IAM và không nêu tên principal, IAM policy không có tác dụng (mục 5.1). A trả `DisabledException` (mục 6.2). C làm lệnh treo hoặc lỗi kết nối, không phải AccessDenied (mục 5.4). D không ảnh hưởng quyền (mục 6.1).
</details>

**Câu 3.** Máy EC2 của ứng dụng cần đọc một SecureString mã hoá bằng customer managed key. Yêu cầu: role của máy chỉ dùng được key thông qua Parameter Store, không gọi KMS trực tiếp được. Cách nào đúng?

- A. Cấp `kms:Decrypt` trên key cho role, với điều kiện `kms:ViaService` = `ssm.<region>.amazonaws.com`.
- B. Cấp `kms:*` cho role và không tạo interface endpoint cho KMS.
- C. Dùng AWS managed key `aws/ssm` thay cho customer managed key.
- D. Cấp `ssm:GetParameter` và bỏ qua quyền KMS, vì Parameter Store tự giải mã.

<details markdown="1">
<summary>Đáp án</summary>

**A.** `kms:ViaService` giới hạn quyền theo dịch vụ gọi KMS (mục 5.3); trong lab, cùng role giải mã được qua Parameter Store nhưng bị từ chối khi gọi thẳng (mục 5.4). B dựa vào mạng thay vì quyền, và cho quá nhiều quyền. C đổi sang key mà mọi principal trong account đều dùng được qua SSM. D sai: Parameter Store gọi KMS dưới danh nghĩa người gọi, nên người gọi phải có `kms:Decrypt` (mục 5.2).
</details>

**Câu 4.** Một quản trị viên lỡ đặt lịch xoá một customer managed key đang được dùng để mã hoá database. Ứng dụng báo lỗi. Cần làm gì để khôi phục?

- A. Gọi `CancelKeyDeletion`; key trở lại Enabled ngay.
- B. Gọi `CancelKeyDeletion`, rồi `EnableKey`.
- C. Tạo key mới cùng alias.
- D. Không làm được; dữ liệu đã mất.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Trong thời gian chờ (7 tới 30 ngày), huỷ lịch xoá được, nhưng key về trạng thái Disabled và phải enable lại (mục 6.3). A thiếu bước enable. C không giải mã được dữ liệu cũ vì key material khác. D chỉ đúng sau khi hết thời gian chờ.
</details>

**Câu 5.** Một công ty yêu cầu key mã hoá phải được thay key material mỗi năm, và không muốn mã hoá lại dữ liệu cũ hay sửa ứng dụng. Cách nào đáp ứng?

- A. Mỗi năm tạo key mới và mã hoá lại toàn bộ dữ liệu.
- B. Bật automatic key rotation cho customer managed key, chu kỳ 365 ngày.
- C. Mỗi năm disable key cũ và enable key mới.
- D. Dùng Multi-Region key.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Rotation tạo material mới cho cùng key ID; dữ liệu cũ vẫn giải mã bằng material cũ, ứng dụng không phải đổi gì (mục 6.1). A tốn công và không cần thiết. C làm dữ liệu cũ không giải mã được. D không liên quan đến rotation.
</details>

Bài tiếp theo chuyển sang người dùng cuối: **Amazon Cognito**. Ta thêm đăng ký và đăng nhập cho frontend todo, để API kiểm tra JWT và mỗi người dùng chỉ thấy todo của mình, thay cho owner `public` dùng chung từ Bài 32.
