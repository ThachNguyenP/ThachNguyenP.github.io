---
layout: post
title:  "343. Blockchain từ khái niệm tới thực hành (Bài 3: Khóa, chữ ký số và địa chỉ ví)."
date:   2026-12-06 14:02:00 +0700
author: thach
categories: [Coding, Blockchain]
tags: [Blockchain, Ruby]
image: assets/images/post_341/blockchain.jpg
series: blockchain
---
Ở ngân hàng, bạn chứng minh mình là chủ tài khoản bằng CMND, mật khẩu, mã OTP, và ngân hàng kiểm tra. Trên blockchain không có ai kiểm tra danh tính. Thay vào đó, mỗi giao dịch mang theo một **chữ ký số**: ai cũng kiểm tra được, nhưng chỉ người giữ **khóa bí mật** mới tạo ra được. Bài này giải thích cơ chế đó và viết lớp `Wallet` cho blockchain mini.

#### Mật mã khóa công khai

Mật mã khóa công khai (public-key cryptography) dùng một **cặp khóa**:

- **Khóa bí mật** (private key): một số ngẫu nhiên 256 bit. Chỉ bạn biết.
- **Khóa công khai** (public key): tính ra từ khóa bí mật. Ai cũng được biết.

Hai điều làm nên tất cả:

1. Từ khóa bí mật tính ra khóa công khai rất dễ, mất vài micro giây. Chiều ngược lại, từ khóa công khai tìm ra khóa bí mật, thì không thể với máy tính hiện nay.
2. Khóa bí mật **ký** được một thông điệp. Ai có khóa công khai cũng **kiểm tra** được chữ ký đó có đúng do khóa bí mật tương ứng tạo ra không, và thông điệp có bị sửa không.

![Ký bằng khóa bí mật, kiểm tra bằng khóa công khai]({{ site.baseurl }}/assets/images/post_343/chu-ky-so.svg)

So với chữ ký tay, chữ ký số khác ở một điểm quan trọng: chữ ký gắn với **nội dung**. Chữ ký cho "An gửi Bình 10" không dùng được cho "An gửi Bình 1000". Kẻ gian không thể cắt chữ ký của bạn dán sang giấy khác.

Bitcoin và Ethereum đều dùng thuật toán **ECDSA** trên đường cong elliptic **secp256k1**. Không cần hiểu toán của đường cong elliptic để dùng nó, chỉ cần nhớ: khóa bí mật là một số, khóa công khai là một điểm trên đường cong, và phép tính "số → điểm" là một chiều.

> Bitcoin từ bản nâng cấp Taproot (2021) còn dùng thêm chữ ký **Schnorr**, vẫn trên secp256k1. Ý tưởng sử dụng giống hệt.

#### Viết lớp Wallet

Ruby có sẵn OpenSSL, đủ để làm mọi thứ. Tạo file `wallet.rb`:

```ruby
require "openssl"
require "digest"

class Wallet
  CURVE = "secp256k1"

  attr_reader :key

  def self.generate = new(OpenSSL::PKey::EC.generate(CURVE))
  def self.load(path) = new(OpenSSL::PKey.read(File.read(path)))

  def initialize(key)
    @key = key
  end

  def save(path)
    File.write(path, key.private_to_pem)
    File.chmod(0o600, path)
  end

  # Khóa công khai dạng nén: 33 byte = 66 ký tự hex
  def public_key_hex = key.public_key.to_octet_string(:compressed).unpack1("H*")

  def address = Wallet.address_of(public_key_hex)

  def sign(message) = key.sign("SHA256", message).unpack1("H*")

  # Địa chỉ = 20 byte cuối của SHA-256(khóa công khai)
  def self.address_of(public_key_hex)
    "0x" + Digest::SHA256.hexdigest([public_key_hex].pack("H*"))[-40..]
  end

  # Kiểm tra chữ ký chỉ với khóa công khai, không cần khóa bí mật
  def self.verify(public_key_hex, message, signature_hex)
    spki = OpenSSL::ASN1::Sequence([
      OpenSSL::ASN1::Sequence([
        OpenSSL::ASN1::ObjectId("id-ecPublicKey"),
        OpenSSL::ASN1::ObjectId(CURVE)
      ]),
      OpenSSL::ASN1::BitString([public_key_hex].pack("H*"))
    ])
    OpenSSL::PKey::EC.new(spki.to_der).verify("SHA256", [signature_hex].pack("H*"), message)
  rescue OpenSSL::PKey::PKeyError, OpenSSL::ASN1::ASN1Error, ArgumentError
    false
  end
end
```

Đi qua từng phần:

- `OpenSSL::PKey::EC.generate("secp256k1")` sinh khóa bí mật từ nguồn ngẫu nhiên của hệ điều hành. **Đừng bao giờ** tự sinh khóa bằng `rand` hay từ một câu bạn nghĩ ra: đã có nhiều ví bị rút sạch vì khóa sinh từ nguồn ngẫu nhiên yếu.
- `public_key_hex` trả về khóa công khai **dạng nén**: 1 byte cho biết tọa độ y chẵn hay lẻ (`02` hoặc `03`), cộng 32 byte tọa độ x. Dạng đầy đủ là 65 byte (`04` + x + y).
- `sign` băm thông điệp bằng SHA-256 rồi ký phần hash. Mọi chữ ký số đều ký trên hash chứ không trên toàn bộ dữ liệu.
- `verify` là phần dài nhất, vì OpenSSL cần khóa công khai bọc trong định dạng ASN.1 chuẩn (SubjectPublicKeyInfo). Ta dựng cấu trúc đó từ 33 byte khóa công khai. Ý tưởng chỉ có một dòng: "khóa công khai này có xác nhận chữ ký này cho thông điệp này không?".
- `verify` trả `false` thay vì ném lỗi khi dữ liệu rác, vì sau này nó sẽ nhận dữ liệu từ mạng, từ người lạ.

#### Thử nghiệm

File `wallet_demo.rb`:

```ruby
require_relative "wallet"

an = Wallet.generate
puts "khóa bí mật : #{an.key.private_key.to_s(16).downcase}"
puts "khóa công khai: #{an.public_key_hex}"
puts "địa chỉ     : #{an.address}"

message = "An gửi Bình 10"
signature = an.sign(message)
puts "chữ ký      : #{signature[0, 40]}… (#{signature.size / 2} byte)"

puts Wallet.verify(an.public_key_hex, message, signature)            # đúng người, đúng nội dung
puts Wallet.verify(an.public_key_hex, "An gửi Bình 1000", signature) # nội dung bị sửa
binh = Wallet.generate
puts Wallet.verify(binh.public_key_hex, message, signature)          # sai người

an.save("an.pem")
puts Wallet.load("an.pem").address == an.address
```

```bash
ruby wallet_demo.rb
```
```
khóa bí mật : d5c4fcb312d3e5c81b54c862f53745405f78cbc239e85d27ed3b66a069aea7b8
khóa công khai: 0289f71ab0f0576240a5cb066a948b78fb79c3ca4cf6366a58bdcfb06d14887440
địa chỉ     : 0xd18e284fd94856a5c52c2366fc3756e777782e4e
chữ ký      : 3045022079aee60016ab56a1fe2df5dddf47651d… (71 byte)
true
false
false
true
```

Khóa của bạn sẽ khác, vì mỗi lần chạy sinh một khóa mới. Có hai điều thú vị khi chạy lại vài lần:

- **Chữ ký đổi mỗi lần ký**, dù cùng khóa, cùng thông điệp. ECDSA dùng thêm một số ngẫu nhiên `k` cho mỗi lần ký. Số `k` này phải bí mật và không bao giờ được dùng lại: năm 2010, Sony để lộ khóa ký phần mềm của máy PS3 chính vì dùng cùng một `k` cho mọi chữ ký. Các ví hiện đại tạo `k` theo chuẩn RFC 6979, tất định từ khóa và thông điệp, để tránh rủi ro nguồn ngẫu nhiên kém.
- **Chữ ký dài 70–72 byte** vì OpenSSL đóng gói theo định dạng DER. Bên trong là hai số `r` và `s`, mỗi số 32 byte. Ethereum lưu dạng gọn 65 byte: `r`, `s` và một byte `v` giúp khôi phục khóa công khai từ chữ ký (nên giao dịch Ethereum không cần kèm khóa công khai).

File `an.pem` chứa khóa bí mật. `save` đặt quyền `600` để chỉ chủ file đọc được (xem lại cách đọc quyền file nếu bạn đã theo [series DevOps]({{ site.baseurl }}/devops-nen-tang-part-3/)).

#### Địa chỉ ví

Khóa công khai dài và khó dùng, nên blockchain rút gọn nó thành **địa chỉ**:

| Blockchain | Cách tính địa chỉ | Ví dụ |
|---|---|---|
| Bitcoin (kiểu cũ) | RIPEMD-160(SHA-256(khóa công khai)), thêm mã kiểm tra, mã hóa Base58 | `1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa` |
| Bitcoin (kiểu mới) | Cùng cách băm, mã hóa Bech32 | `bc1q…` |
| Ethereum | 20 byte cuối của Keccak-256(khóa công khai đầy đủ, bỏ byte `04`) | `0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266` |
| Blockchain mini | 20 byte cuối của SHA-256(khóa công khai nén) | `0xd18e284fd94856a5…` |

Ta bắt chước Ethereum nhưng dùng SHA-256 vì thư viện chuẩn của Ruby không có Keccak. Ý tưởng giống nhau:

- Địa chỉ ngắn hơn khóa công khai (20 byte so với 33 byte).
- Từ địa chỉ không suy ra được khóa công khai. Khóa công khai chỉ lộ ra khi bạn ký giao dịch đầu tiên.
- Ai cũng tạo được địa chỉ mà không cần hỏi ai, không cần kết nối mạng. Không có "đăng ký tài khoản" trên blockchain: sinh một cặp khóa là có tài khoản.

Vì có 2^160 địa chỉ, hai người sinh trùng địa chỉ là chuyện không xảy ra trong thực tế.

Địa chỉ Ethereum ở trên có chữ hoa chữ thường xen kẽ. Đó là **mã kiểm tra EIP-55**: chữ nào viết hoa được quyết định bởi hash của địa chỉ. Gõ sai một ký tự thì kiểu chữ không còn khớp, ví sẽ báo lỗi thay vì gửi tiền đi mất. Bài 13 bạn sẽ gặp đúng lỗi này.

#### Ví thực chất là gì

Đến đây có thể nói chính xác: **ví không chứa tiền**. Số dư nằm trên blockchain, gắn với địa chỉ. Ví chỉ giữ khóa bí mật và dùng nó để ký. Hệ quả:

- **Ai có khóa bí mật là chủ tiền.** Không có ai để khiếu nại, không có cách khôi phục.
- **Mất khóa là mất tiền vĩnh viễn.** Ước tính hàng triệu BTC đã mất theo cách này.
- **Ví tự quản** (non-custodial: MetaMask, Rabby, ví phần cứng Ledger, Trezor): bạn giữ khóa. **Ví lưu ký** (custodial: tài khoản trên sàn giao dịch): sàn giữ khóa, bạn chỉ có một dòng trong database của sàn, quay lại đúng mô hình ngân hàng.
- **Ví nóng** giữ khóa trên máy có kết nối mạng, tiện nhưng dễ bị tấn công hơn. **Ví lạnh** (ví phần cứng, giấy) giữ khóa tách khỏi mạng, giao dịch được ký bên trong thiết bị.

Các ví hiện đại không bắt bạn chép khóa bí mật mà cho bạn **12 hoặc 24 từ khôi phục** (seed phrase, chuẩn BIP-39), ví dụ `army van defense carry jealous true…`. Từ bộ từ này, ví sinh ra được vô số cặp khóa theo một cây phân cấp (chuẩn BIP-32/BIP-44). Chép 12 từ ra giấy là sao lưu được mọi tài khoản. Và cũng vì thế, **ai có 12 từ đó là có toàn bộ tài sản của bạn**. Không nhập nó vào website nào, không chụp ảnh, không lưu trong ghi chú điện thoại. "Hỗ trợ viên" nào hỏi seed phrase đều là lừa đảo.

#### Tóm tắt

- Khóa bí mật ký, khóa công khai kiểm tra. Từ khóa công khai không tìm ra khóa bí mật.
- Chữ ký gắn với nội dung: sửa một ký tự là chữ ký không còn hợp lệ.
- Địa chỉ là hash rút gọn của khóa công khai. Tạo tài khoản blockchain chỉ là sinh một cặp khóa.
- Ví giữ khóa, không giữ tiền. Giữ khóa là giữ tiền.

Có hash và chữ ký, ta đủ đồ nghề để xây cấu trúc chính: **block nối với nhau thành chuỗi**.
