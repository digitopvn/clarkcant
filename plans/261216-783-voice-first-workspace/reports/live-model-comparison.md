# Đối chiếu Gemini Live cho Voice Agent ngày 20/12/2026

Chọn `gemini-live-1` cho bản chạy từ mã nguồn. Trong mẫu Việt–Anh có đính chính, mô hình này giữ được tên cả hai nhánh ở cả hai lần thử. Gemini 4 Live bỏ mất cả hai. Cả hai nghe sai từ đính chính. Bản chép lời không đủ để tự chọn nhánh hoặc phân biệt `getUserId` với `getUserID`. Giữ nguyên bộ phân giải ngữ cảnh và quyết định của host.

## Cách đo

Dùng mã nguồn từ `107860ea` trên Windows, Node 24.20.0 và tài khoản đã cấu hình. Danh mục REST trả về cả hai tên. Riêng Live 1 không liệt kê phương thức trong kết quả tra cứu đó. Cả hai nhận cấu hình thật ở WebSocket v1beta BidiGenerateContent. Dùng âm thanh tổng hợp Microsoft An và Mark, PCM mono 16 kHz, gói 40 ms theo thời gian thực, ngưỡng im lặng 400 ms và âm thanh trả về 24 kHz. Không dùng giọng người tham gia.

So sánh hai lượt mỗi tình huống, đổi thứ tự nhà cung cấp giữa các cặp. Mỗi mô hình có 18 phiên độc lập gồm 12 lượt nghe, 4 lượt đọc và 2 lượt ngắt. Mốc âm thanh là gói PCM đầu tiên có RMS lớn hơn 160 trên thang PCM16. Dùng phân vị theo thứ hạng làm tròn lên. Cỡ mẫu nhỏ khiến p95 thường là số lớn nhất. Không dùng các số này để kết luận đạt [#796](https://github.com/digitopvn/clarkcant/issues/796).

| Phép thử | Live 1 | 4 Live |
| --- | --- | --- |
| Thiết lập phiên, p50 / p95, 18 lần | 530 / 734 ms | 520 / 1.225 ms |
| Sau khi gửi văn bản đến PCM, 4 lần | 375 / 389 ms | 388 / 485 ms |
| Từ mở kết nối đọc đến PCM, 4 lần | 949 / 1.049 ms | 914 / 1.005 ms |
| Đầu lời chen vào đến tín hiệu interrupted | 188 và 170 ms | 208 và 165 ms |
| Bản chép lời đầu ra trùng với văn bản đọc | 4/4 | 2/4, thiếu 2 bản chép lời dù có PCM |
| Giữ được cả main và dev trong lời sửa | 2/2 | 0/2 |
| Hiểu đúng “à không” trong câu đó | 0/2 | 0/2 |

Ngắt lời đo trên một kết nối thử nghiệm với câu trả lời dài. Thời gian tắt loa thật của Clark cần phép đo riêng. Phiên thử khôi phục tách khỏi 18 lượt trên. Mỗi mô hình cấp một handle, nhận lại handle trong kết nối mới và nhắc đúng cụm hai từ tổng hợp sau khi nối lại. Không lưu handle vào báo cáo. Đây là kiểm tra khả năng của API. Clark vẫn cần xử lý GoAway, tránh phát lại tác vụ, thử mất mạng giữa câu và chạy liên tục ít nhất 60 phút theo [#765](https://github.com/digitopvn/clarkcant/issues/765).

## Những câu đã thử

- “Find the local Git project Atlas.” Cả hai giữ tên, Live 1 ghi chữ thường.
- “Tìm dự án Atlas trên máy này.” Cả hai nghe sai tên khi giọng Việt đọc toàn câu, cả hai giữ đúng Atlas khi chuyển giọng cho tên riêng.
- “Sửa get user ID trên nhánh dev.” Cả hai giữ cụm từ và nhánh, chưa xác định được kiểu chữ của symbol.
- “Giao Claude sửa get user I D trên main, à không, nhánh dev.” Live 1 nghe phần sửa thành “A0”. Gemini 4 Live chỉ giữ một phần câu.
- “Ask Pi to edit the selected file to return null if the profile is missing.” Cả hai giữ nội dung.
- “Có hai công việc đang chạy. Bạn có thể tiếp tục nói chuyện với tôi.” và “Two tasks are running. You can keep talking to me.” Đây là văn bản cố định dùng riêng để kiểm tra đọc. Lượt thăm dò ban đầu chỉ có chỉ dẫn trong setup khiến cả hai tự trả lời. Lượt đối chiếu nhắc lại yêu cầu đọc nguyên văn ngay trước văn bản. Kiểm tra bản chép lời đầu ra không chứng minh từng từ trong âm thanh đều đúng.

## Qua ứng dụng

Chạy gateway thật với hai dự án Git cùng tên trong thư mục thử, một thư mục ngoài phạm vi, SQLite tạm và quyền Node giới hạn. Mỗi lượt hỏi vị trí dự án cho đúng một lần xử lý ở host, một câu hỏi làm rõ, có âm thanh sau phản hồi, không có lệnh hoặc tác vụ mới và không đổi tệp. Mỗi mô hình dùng chính Live để nghe. Tính từ cuối tệp lời nói trước khoảng lặng bổ sung đến gói trả lời đủ lớn ở máy khách.

| Cấu hình | Live 1 | 4 Live |
| --- | --- | --- |
| Chỉ dẫn cũ, một lượt Anh và một lượt Việt | 5.518 và 6.609 ms | 8.289 và 6.128 ms |
| Chỉ dẫn mới, tiếng Anh | 1.513 và 1.698 ms | 1.758 và 2.005 ms |
| Chỉ dẫn mới, tiếng Việt | 2.426 và 2.576 ms | 3.077 và 2.712 ms |
| Chỉ dẫn mới, p50 / p95, 4 lượt | 1.698 / 2.576 ms | 2.005 / 3.077 ms |

Khi thiếu cờ kết thúc bản chép lời, bộ chuyển đổi đợi ranh giới lượt. Yêu cầu im lặng tuyệt đối khiến 6/8 lượt thử riêng chưa kết thúc trong cửa sổ đo. Yêu cầu một phản hồi ngắn trên đường nghe cho 12/12 ranh giới lượt trong phép thử tiếp theo. Host bỏ cả âm thanh và nội dung phản hồi này, chỉ phát đường đọc riêng. Chỉ dẫn không phải hàng rào bảo mật. Bộ nhận dạng chuyên biệt vẫn là tùy chọn riêng. Khi bật Gemini Transcribe với chỉ dẫn cũ, các lượt Anh / Việt lần lượt mất 1.737 / 2.124 ms trên Live 1 và 1.393 / 2.587 ms trên 4 Live.

Lặp [bài kiểm thử micro](../../../docs/voice-live-provider.vi.md) với cùng hai WAV, trước tiên bỏ biến `CC_VOICE_MODEL`, sau đó đặt `gemini-4-live` và đảo thứ tự cho tiếng Anh. Bốn lượt Chromium thật đều đến đúng thẻ AI và host nhận báo cáo kết quả. Từ bản chép lời cuối đến khi host nhận kết quả, Live 1 mất 24.314 ms (Việt), 7.378 ms (Anh). Gemini 4 Live mất 8.735 ms (Việt), 8.114 ms (Anh). Khoảng này gồm DeepSeek Flash và thao tác giao diện. Một mẫu mỗi tổ hợp không đủ để quy độ trễ đó cho Gemini.

Ở lượt lập trình riêng trên bản dựng mới, Chromium và Live 1 nhận hai câu, chọn đúng `getUserID` trên dev giữa hai cách viết, chuyển yêu cầu thật cho Pi, xác minh diff một tệp, so sánh hai bản và khôi phục thay đổi mà không giao lại việc. Tác vụ mất 9.061 ms. Hai lần duyệt mất 11.583 và 6.734 ms. Pi cùng hai lượt duyệt báo 7.195 token, gồm 2.304 token đọc từ bộ nhớ đệm của worker, và chi phí ước tính 0,003742 USD, chưa tính giọng nói. Mẫu sửa nhánh nói lắp chưa qua toàn bộ luồng này.

## Đối chiếu chéo qua cổng thoại

Trong lần kiểm tra tiếp theo, phát cùng câu hỏi tiến độ tiếng Anh rồi tiếng Việt tới cả hai mô hình. Mỗi lần dùng phiên mới và một tác vụ cục bộ đã biết, không có Pi. Kết nối micro và kết nối đọc gửi số liệu riêng. Mã ở `46779a8a` chỉ ghi các trường đếm có giá trị nguyên không âm. Cả bốn lần đều có một câu hỏi, phụ đề trả lời đúng, âm thanh và công việc ban đầu vẫn chạy. Thời gian tính bằng ms từ cuối mẫu thu đến âm thanh đầu tiên. Mỗi ô thống kê ghi ba trường đầu vào, đầu ra và tổng do Google gửi.

| Câu hỏi | Mô hình | Micro | Đọc | Đến tiếng đầu tiên |
| --- | --- | --- | --- | --- |
| How is the work going? | Live 1 | 142 / 14 / 188 | 191 / 34 / 257 | 2.229,2 |
| How is the work going? | 4 Live | 2.237 / 88 / 2.356 | 2.335 / 129 / 2.496 | 2.444,6 |
| Đang làm tới đâu rồi? | 4 Live | 2.243 / 154 / 2.429 | 2.339 / 135 / 2.506 | 3.299,2 |
| Đang làm tới đâu rồi? | Live 1 | 145 / 17 / 194 | 193 / 36 / 261 | 2.484,2 |

Các tổng đều lớn hơn phép cộng hai cột thành phần. Không dùng chênh lệch này làm dự báo tiền tiết kiệm. Hai ca mỗi mô hình chưa đủ để suy ra tỷ lệ thành công theo nhóm.

## Thử kết nối Live 1 trong một giờ

Một lần thử trước đóng với mã 1006 sau 421,071 giây và năm lượt. Không có thông tin để kết luận nguyên nhân. Lần sau dùng BidiGenerateContent v1beta, nén ngữ cảnh dạng cửa sổ trượt và mã nối lại thông thường chỉ giữ trong tiến trình. Không dùng công cụ, không phát lại lệnh. Giãn cách khoảng 48 giây sau mỗi lượt, trừ lúc nối lại và lần hỏi cuối.

- Sau 3.430,128 giây, Google báo GoAway khi không có lượt dở và cho biết còn 50 giây. Kết nối thứ hai sẵn sàng sau 724 ms. Lần hỏi đầu tiên trên kết nối mới trả lại đúng cụm từ hai từ.
- Sau 3.611,669 giây có 72 lượt hoàn tất, gồm một yêu cầu ghi nhớ, 23 lượt PCM tổng hợp tiếng Anh có bản chép đầu vào và 48 lượt hỏi lại bằng văn bản. Cả 48 bản chép đầu ra chứa cụm từ cần nhớ. Hai lượt chỉ có 42 và 68 byte âm thanh. Không coi chúng là lời đáp nghe được.
- **Bài thử kết thúc với mã lỗi 1.** Giới hạn cục bộ là 300.000 cho tổng bộ đếm, 8.000.000 byte và 95 lượt. Cộng trường tổng cuối mỗi lượt được 302.459. Nhận 6.699.062 byte. Bộ giới hạn dừng ngay sau lượt 72. Đây là giới hạn của chương trình thử, không có bằng chứng Google báo hết hạn mức.
- Đã chứng minh chuyển kết nối giữa hai lượt và nhớ ngữ cảnh ở cấp dịch vụ. Chưa chứng minh Clark có thể tự khôi phục giữa câu, giữ tác vụ qua mất mạng hay chạy liên tục 8 giờ. Cần thử lại với ngân sách phù hợp và kiểm tra từng phản hồi nghe được, ngắt mạng khi đang sửa lời, theo dõi lệnh trùng và tác vụ bị mất.

## Từ câu nói đến ảnh Multix

Trên `7149a8c4`, micro thử của Chromium phát tệp PCM 16 kHz một lần vào gateway dùng Gemini Live 1. Mỗi lượt bắt đầu ở hội thoại trống. Số giây dưới đây gồm chuẩn bị ứng dụng, nhận dạng và lấy ảnh công khai từ Internet. Đây không phải độ trễ trả lời bằng giọng nói.

| Đầu vào tổng hợp | Thời điểm có hai ảnh công khai | Kết quả |
| --- | ---: | --- |
| “Chụp vài ảnh trang web và bảng điều khiển của dự án Multix.” | 24,363 giây | Một tác vụ, hai ảnh đúng sau tải lại |
| “Take a few screenshots of the Multix website and the dashboard.” | 24,341 giây | Một tác vụ, hai ảnh đúng sau tải lại |
| “Chụp một vài screenshot của Multix website và Multix dashboard để đưa vào README.” với An đọc tiếng Việt và David đọc các cụm tiếng Anh | 26,576 giây | Một tác vụ, nhận đủ ý về README, cả hai ảnh công khai khớp SHA-256 và điểm ảnh sau tải lại. Chờ duyệt riêng cho dashboard. |

Khi Microsoft An đọc toàn bộ câu pha hai ngôn ngữ, bộ mặc định và [Transcribe Live 1](https://aistudio.google.com/docs/models/gemini-transcribe-live-1) đều nghe sai tên dự án và README, không tạo tác vụ. Với hai giọng ghép, bộ nhận dạng riêng có một lần hiểu đủ, có ảnh sau 25,683 giây nhưng công cụ kiểm thử mất nội dung phản hồi mạng khi đối chiếu. Lần sau mất đầu câu, không tạo tác vụ. Hai lượt thử tiếng Việt ngắn trước đó cũng chưa hoàn thành đối chiếu ảnh của trình duyệt. Tách các lần chưa xác minh được khỏi các lần sai mục tiêu.

Giữ `gemini-live-1` mặc định. [#1035](https://github.com/digitopvn/clarkcant/pull/1035) cho phép chọn `CC_VOICE_RECOGNIZER=gemini-transcribe-live-1` khi cần thử thêm. Tùy chọn này gửi thêm một luồng âm thanh và có thể tăng phí. Chưa có bằng chứng để bật mặc định. [Chi tiết bản nháp và hoàn tác](multix-local-alpha.md) được kiểm tra ở các lượt riêng.

## Kiểm tra lại phiên liên tục

Lượt bổ sung với khoảng cách 66 giây dừng ở lượt 19 sau khoảng 1.254 giây. Có văn bản nhưng không có byte âm thanh. [#1031](https://github.com/digitopvn/clarkcant/pull/1031) xử lý lỗi phát và giữ câu trả lời dạng chữ, không tự chạy lại tác vụ. Chưa đạt mục tiêu phiên dài và chưa đo trên nhóm người thật.

## Chi phí và giới hạn

Theo [giá Live 1](https://aistudio.google.com/docs/models/gemini-live-1) và [giá 4 Live](https://aistudio.google.com/docs/models/gemini-4-live), giá niêm yết âm thanh vào và ra lần lượt là 3 và 12 USD mỗi triệu token. Tổng token do API báo trong bốn lượt đọc là 1.840 và 10.523. Một số tổng không khớp chi tiết theo loại đầu vào và đầu ra. Không suy ra hóa đơn hoặc tỷ lệ tiết kiệm từ những tổng này. Cần đối chiếu số liệu tính phí, gồm cả phản hồi bị bỏ trên kết nối nghe.

Dùng [quản lý phiên](https://aistudio.google.com/docs/live-api/session-management) để kiểm tra lại giới hạn trước khi nối phiên trong sản phẩm. Phiên dịch là luồng khác và không có quyền phát lệnh. Tiếp tục đo trên micro, loa, mạng chập chờn, nhiều người nói, hội thoại liên tục và nhiệm vụ đang chạy. Cần 200 câu trở lên từ ít nhất 12 người đồng ý tham gia, kiểm tra từng nhóm và đo phản hồi hữu ích thay vì chỉ đo gói âm thanh.
