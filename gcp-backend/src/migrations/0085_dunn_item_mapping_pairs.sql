BEGIN;

LOCK TABLE serving.dunn_xformity_item_mappings IN ACCESS EXCLUSIVE MODE;

CREATE TABLE serving.dunn_xformity_item_mapping_pairs (
  code text NOT NULL REFERENCES serving.dunn_xformity_item_mappings(code) ON DELETE CASCADE,
  plum_item_id text NOT NULL,
  plum_button_name text COLLATE "C" NOT NULL,
  PRIMARY KEY (plum_item_id, plum_button_name)
);
CREATE INDEX dunn_xformity_item_mapping_pairs_code
  ON serving.dunn_xformity_item_mapping_pairs(code);

INSERT INTO serving.dunn_xformity_item_mapping_pairs (code, plum_item_id, plum_button_name)
SELECT code, plum_item_id, plum_button_name FROM serving.dunn_xformity_item_mappings;

ALTER TABLE serving.dunn_xformity_item_mappings
  DROP COLUMN plum_item_id,
  DROP COLUMN plum_button_name;

COMMIT;
