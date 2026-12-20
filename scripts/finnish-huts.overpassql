[out:json][timeout:60];
area["ISO3166-1"="FI"]["admin_level"="2"]->.fin;
(
 nwr["tourism"~"^(wilderness_hut|alpine_hut)$"](area.fin);
 nwr["shelter_type"="basic_hut"](area.fin);
 nwr["name"~"(päivätu(pa|vat)|varaustu(pa|vat)|autiotu(pa|vat)|vuokratu(pa|vat)|vuokrakämppä|autiokämppä|erätupa|raststuga|ödestuga|reserveringsstuga|hyresstuga|dagstuga|day.trip hut|reservable hut|rental hut|open wilderness hut)",i](area.fin);
);
out center;
