# 이미지와 음악 출처

## 날씨별 캐럴

사용자 화면과 무대에서 사용하는 네 곡의 원곡은 보호기간이 만료됐다. 아래 녹음과 MIDI 편곡은 CC0로 공개됐으며, 사이트의 MP3 파일은 `public/carols/v1/`에 있다. [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/deed.ko)

- **고요한 밤**은 Mystery Mammal의 녹음이다. [Silent Night 원본](https://commons.wikimedia.org/wiki/File:Mystery_Mammal_-_04_-_Silent_Night.ogg)
- **징글벨**은 James Lord Pierpont의 곡을 Rabanus Flavus가 편곡한 MIDI로 제작했다. 이 사이트용 연주는 피아노와 종의 음색을 직접 합성해 만들었으며 CC0로 제공한다. [Jingle Bells MIDI 원본](https://commons.wikimedia.org/wiki/File:Jingle_Bells.mid)
- **참 반가운 성도여**는 Mystery Mammal의 녹음이다. [O Come All Ye Faithful 원본](https://commons.wikimedia.org/wiki/File:Mystery_Mammal_-_05_-_O_Come_All_Ye_Faithful.ogg)
- **곧 오소서 임마누엘**은 Mystery Mammal의 녹음이다. [O Come O Come Emmanuel 원본](https://commons.wikimedia.org/wiki/File:Mystery_Mammal_-_02_-_O_Come_O_Come_Emmanuel.ogg)

## 다른 자료

- `public/kcc-mark.jpg`: 사용자 Google Drive의 **공용 파일/로고/KCC마크.jpeg**. [원본 파일](https://drive.google.com/file/d/1K2GSnjHrowUm9XJ2Oo14_0dT7GGX7L2J/view)을 사용자의 재사용 승인에 따라 수정 없이 복사했다. 원본 크기는 404×440이다. 출처 기록과 투명 로고 자산의 원본으로 보관하며 직접 화면에 표시하지 않는다. 별도 성균관대학교 로고는 사용하지 않았다.
- `public/kcc-mark-transparent.png`: 위 KCC 원본 마크를 이미지 편집 도구로 배경 제거한 투명 PNG. 삼각 외곽과 내부 선의 형태를 원본과 비교해 확인하고, 바깥 흰 배경과 내부 빈 공간을 투명하게 처리했다. 사용자 홈 왼쪽 위에서 배경 상자 없이 표시하며 어두운 야경 위에서 보이도록 CSS로 흰색 반전한다. 원본 JPG는 유지한다.
- `public/full-moon.webp`: 사용자 홈과 TV 버전의 하늘에 별도로 표시하는 보름달 자산. 새로 생성한 따뜻한 아이보리 월면과 얇은 후광을 투명 배경으로 보존하고 512×512 WebP로 축소·형식 변환했다. 원본 밤·트리 사진은 수정하지 않았다. 공통 트리 마스크 안에서 산타보다 뒤, 트리 왼쪽 위에 정적으로 배치하며, 휴대폰·가로가 넓은 화면에서 위치와 크기를 조절한다. 달 버튼에서는 제작자의 정적 편지를 열 수 있다.
- `public/winter-tree.webp`: 사용자가 제공한 트리와 승인한 밤·서울 야경 방향을 바탕으로 생성한 행사 배경. 생성 원본을 WebP로 변환했으며, 제목과 편지 장식은 웹 화면에서 별도로 표시한다.
- `public/santa-sleigh.webp`: 사용자가 제공한 산타 썰매 실루엣 참고와 밤하늘 연출 요청을 바탕으로 새로 생성한 투명 배경 자산. 왼쪽의 산타 썰매와 오른쪽으로 향하는 순록 세 마리, 선두 루돌프의 작은 붉은 코를 표현했다. 생성 원본 PNG를 알파 채널을 유지한 WebP로 형식 변환했다. 크기는 2172×724(3:1)이며, 배경 제거·형태 수정은 하지 않았다.
- `public/annual-tree-share-v2.jpg`: 카카오톡 등 링크 공유용으로 새로 생성한 겨울밤 카드. 기존 `winter-tree.webp`를 참고해 초록 트리를 오른쪽에, 서울 야경과 한강 빛을 아래에 재구성하고, 왼쪽에 행사명·‘마음을 걸어두는 밤’·2026.12.19를 담았다. 생성 결과의 문구를 시각 검수한 뒤 1200×630 JPEG로 리사이즈·형식 변환했다. 개인 편지나 참여정보는 포함하지 않는다.
- `public/winter-night.mp3`: 행사용으로 새로 작곡·편곡한 72 BPM의 피아노·첼레스타·웜 패드 연주 루프(약 80초). 기존 곡의 녹음·가사·악보를 사용하지 않았다. `scripts/generate-stage-music.py`로 오프라인 재생성할 수 있다. 악기 음원은 Tim Brechbill(2004)·David Bolton(2010)의 TimGM6mb SoundFont(GPL-2)이며, 음악 자산과 생성 소스는 GPL-2.0-only로 배포한다. 정확한 폰트 원본·출처·GPL 전문은 `assets/music-source/`, 공개 음원의 라이선스·소스 링크는 `public/winter-night-LICENSE.txt`에 포함했다.
- `public/annual-tree-share-v3.jpg`: 사용자가 제공한 금빛 크리스마스 트리 사진을 바탕으로 생성·편집한 카카오톡 공유 이미지. 오른쪽 트리의 위아래를 크게 크롭하고, 왼쪽에는 ‘63대 KCC 본부 / 애뉴얼파티’를 가장 크게, ‘마음을 걸어두는 밤’은 작은 보조 문구로 배치했다. 제공 사진의 표식은 제거하지 않았다. 1200×630 JPEG로 형식 변환했으며, 사이트 본문의 트리 그림과 채팅용 버건디 시안은 교체하지 않았다.
- `public/winter-tree-wide.webp`: 기존 세로형 `winter-tree.webp`를 참고해 같은 서울 겨울 야경·한강·눈밭을 좌우로 확장한 TV용 연속 배경. 중앙 트리와 파란 밤의 그림체를 유지하고, 글자·새 트리·별도 패널 없이 풍경을 이어 그렸다. 생성 결과를 시각 검수한 뒤 2560×1440(16:9) WebP로 리사이즈·형식 변환했다. 기존 세로형 원본과 공유 썸네일은 수정하지 않았다.
- `public/winter-tree-stage-photo.webp`: 사용자가 제공한 실사 트리 참고를 바탕으로 새로 생성한 TV용 겨울밤 배경. 짙은 청록색 밤·서울/한강의 낮은 불빛 지평선·눈밭 위에 실사 질감의 전나무를 중앙에 배치했다. 고정된 장식은 꼭대기 금색 별 하나와 따뜻한 전구 조명이며, 본체의 빨강/금색 볼·리본·선물·글자·QR·로고는 포함하지 않는다. 편지 장식은 화면에서 별도로 겹쳐 표시하도록 비워두었다. 생성 원본을 시각 검수한 뒤 2560×1440(16:9) WebP로 형식 변환했다.
- `public/stage-ornaments/{red-ball,gold-ball,red-glitter,bow,gold-drop,gold-texture}.webp`: 사용자의 실사 장식 참고와 트리의 따뜻한 금빛 조명에 맞춰 새로 생성한 투명 장식 여섯 종. 3×2 생성 원본에서 각 셀의 실제 보이는 물체 범위를 크롭하고 약 4% 투명 여백을 더한 뒤 긴 변 384px의 WebP로 변환했다. 빨강/금색 볼·빨강 글리터 볼·붉은 리본·금색 드롭·무늬 금색 볼이며, 픽셀 기반 배경 제거·색상 변경 없이 원본 투명도를 유지했다. 편지가 등록될 때 트리 위에 별도로 표시하는 자산이다. 새 편지 선택지에서는 `gold-texture`를 제외한 다섯 종을 제공하고, 기존 편지의 무늬 금색 볼 표시는 유지한다.

- `public/annual-tree-share-v4.jpg`: 사용자 공유 화면 참고를 바탕으로 기존 실사 트리·서울 야경 사진과 KCC 원본 마크를 참조해 새로 생성한 카카오톡 공유 카드. 왼쪽에는 ‘63대 KCC 본부’와 큰 ‘애뉴얼파티’, 오른쪽에는 별이 보이는 금빛 전나무와 붉은색·금색 장식을 배치하고 하단에는 한강과 도시 불빛을 이어 담았다. 좌상단 KCC 마크와 왼쪽의 간결한 행사명은 야경 위에서 읽히도록 배치했다. 눈발과 반짝이는 작은 별, 보름달 앞 산타·루돌프 썰매 실루엣을 추가하고 글자와 트리의 별을 가리지 않게 했다. KCC 로고는 원본을 추가 참조해 형태를 교정했다. 부제·날짜·닉네임·편지 데이터·QR·조작 버튼은 포함하지 않는다. 최종 결과를 시각 검수하고 1200×630 JPEG로 형식 변환했다. OG/Twitter 이미지에 새 v4 파일명을 사용하며 사이트 본문의 배경·트리는 교체하지 않는다.

- `public/annual-tree-clear.webp`와 `public/annual-tree-snow.webp`는 사용자가 올린 세로 사진(1049×1500)에서 별·가지·줄기를 오려 기존 강변 사진의 화단에 합성한 무손실 WebP(1672×941)다. 눈이 쌓인 장면은 같은 트리의 가지에 있던 눈을 보강했다. 사용자 화면과 무대에서 눈을 전환하면 두 사진이 3초 동안 페이드한다. `public/tree-sky-mask.svg`는 합성한 트리의 윤곽을 따라 달과 산타를 가린다.
- `public/annual-tree-share-v5.png`는 기존 1200×630 공유 카드의 왼쪽 아래 강변에 케빈 포스터 게시판을 배치한 이미지다. 사용자가 제공한 맑은 날 사진에서 게시판을 직접 오려 기존 v4 카드 위에 합성했다. 게시판 밖의 원본 픽셀을 보존하도록 무손실 PNG로 저장했다.
- `public/annual-tree-share-v6.png`는 같은 1200×630 구도에 사용자 화면과 무대에 쓰는 트리 누끼와 장식, 작은 눈송이 32개를 합성한 공유 카드다. 왼쪽 아래 케빈 포스터, 행사명, KCC 마크, 달과 썰매는 기존 카드의 원본 픽셀을 유지했다.
- `public/annual-tree-share-v7.png`는 사용자 화면의 `annual-tree-clear.webp`로 만든 1200×630 공유 카드다. 사진 속 별부터 화단까지 트리 전체와 왼쪽 아래 케빈 포스터를 담고, 사이트의 KCC 마크와 보름달, 산타 썰매를 얹었다.
